export default {
  async fetch(request) {
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Content-Type": "application/json; charset=utf-8"
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

    const reqUrl = new URL(request.url);
    const targetUrl = reqUrl.searchParams.get("url");

    const cleanText = (raw) => {
      return raw
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;|&amp;|&quot;|&#39;|&lt;|&gt;/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    };

    const formatLongSummary = (rawText) => {
      const text = cleanText(rawText);
      if (text.length <= 380) return text;
      const cut = text.slice(0, 400);
      const lastPeriod = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("！"), cut.lastIndexOf("？"));
      return lastPeriod >= 220 ? cut.slice(0, lastPeriod + 1) : cut + "…";
    };

    // 清理 YouTube 影片說明欄（過濾掉頻道訂閱、社群連結、Hashtag 雜訊）
    const cleanYtDescription = (raw) => {
      const lines = raw
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(l =>
          l.length > 0 &&
          !l.startsWith("#") &&
          !/訂閱中央社|官方網站|Facebook|Instagram|Line|App|看更多|新聞稿|完整報導|https?:\/\//i.test(l)
        );
      return formatLongSummary(lines.join(" "));
    };

    // ========== 模式 A：針對單一網址抓取 250～400 字完整內文摘要 ==========
    if (targetUrl && targetUrl.startsWith("https://")) {
      try {
        const res = await fetch(targetUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            "Accept-Language": "zh-TW,zh;q=0.9"
          }
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
        const html = await res.text();

        // 若為 YouTube 影片網址，擷取影片完整說明文
        if (targetUrl.includes("youtube.com/watch")) {
          const descMatch = html.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
          if (descMatch) {
            const unescaped = JSON.parse(`"${descMatch[1]}"`);
            return new Response(JSON.stringify({ summary: cleanYtDescription(unescaped) }), { headers: corsHeaders });
          }
        }

        // 報導者與公視新聞內文提取
        let articleScope = html;
        const mainMatch =
          html.match(/<div[^>]+class=["'][^"']*(?:paragraph|post-article|article-body|story-body)[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<(?:div|section|footer)/i) ||
          html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
        if (mainMatch) articleScope = mainMatch[1];

        const rawBlocks = articleScope.includes("<p")
          ? [...articleScope.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map(m => m[1])
          : articleScope.split(/<br\s*\/?>/gi);

        const paragraphs = rawBlocks
          .map(p => cleanText(p))
          .filter(p =>
            p.length >= 20 &&
            !/訂閱|版權所有|延伸閱讀|看更多|點我看|相關新聞|記者.*報導$|編輯：|攝影：|圖片來源/.test(p)
          );

        const summary = formatLongSummary(paragraphs.slice(0, 8).join(" "));
        return new Response(JSON.stringify({ summary }), { headers: corsHeaders });
      } catch (e) {
        return new Response(JSON.stringify({ summary: "", error: e.message }), { headers: corsHeaders });
      }
    }

    // ========== 模式 B：抓取本週（近 7 天）新聞與中央社 YouTube 影片 ==========
    const cutoffTime = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const results = [];
    const seenLinks = new Set();

    // 1. 報導者 RSS
    const reporterTask = (async () => {
      try {
        const res = await fetch("https://www.twreporter.org/a/rss2.xml", { headers: { "User-Agent": "Mozilla/5.0" } });
        if (!res.ok) return;
        const xml = await res.text();
        const items = [...xml.matchAll(/<(?:item|entry)>([\s\S]*?)<\/(?:item|entry)>/g)];
        for (const m of items) {
          const block = m[1];
          const title = cleanText(block.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1] || "");
          const link = (block.match(/<link[^>]*href=["']([^"']+)["']/)?.[1] || block.match(/<link[^>]*>([\s\S]*?)<\/link>/)?.[1] || "").trim();
          const rawDesc = block.match(/<content:encoded[^>]*>([\s\S]*?)<\/content:encoded>/)?.[1] || block.match(/<description[^>]*>([\s\S]*?)<\/description>/)?.[1] || "";
          const rawCat = cleanText(block.match(/<category[^>]*>([\s\S]*?)<\/category>/)?.[1] || "");
          const dateStr = (block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] || "").trim();
          const pubTime = dateStr ? Date.parse(dateStr) : Date.now();
          if (!isNaN(pubTime) && pubTime < cutoffTime) continue;

          if (title && link && !seenLinks.has(link)) {
            seenLinks.add(link);
            results.push({
              source: "報導者",
              tag: rawCat || "深度專題",
              title,
              summary: formatLongSummary(rawDesc),
              link,
              youtube: "",
              time: isNaN(pubTime) ? Date.now() : pubTime
            });
          }
        }
      } catch (e) {}
    })();

    // 2. 中央社 YouTube 頻道 (@cnalive)
    const cnaYoutubeTask = (async () => {
      try {
        // 先從中央社頻道首頁取得官方 channelId（若失敗則用備用 ID）
        let channelId = "UC74-r581c012119388894";
        try {
          const chRes = await fetch("https://www.youtube.com/@cnalive", {
            headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" }
          });
          if (chRes.ok) {
            const chHtml = await chRes.text();
            const idMatch = chHtml.match(/"externalId":"(UC[\w-]+)"/) || chHtml.match(/channel_id=(UC[\w-]+)/);
            if (idMatch) channelId = idMatch[1];
          }
        } catch (e) {}

        const ytFeedUrl = `https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`;
        const res = await fetch(ytFeedUrl, { headers: { "User-Agent": "Mozilla/5.0" } });
        if (!res.ok) return;
        const xml = await res.text();
        const entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)];

        for (const m of entries) {
          const block = m[1];
          const videoId = (block.match(/<yt:videoId>([\s\S]*?)<\/yt:videoId>/)?.[1] || "").trim();
          const title = cleanText(block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || "");
          const rawDesc = block.match(/<media:description>([\s\S]*?)<\/media:description>/)?.[1] || "";
          const pubStr = (block.match(/<published>([\s\S]*?)<\/published>/)?.[1] || "").trim();
          const pubTime = pubStr ? Date.parse(pubStr) : Date.now();

          if (!isNaN(pubTime) && pubTime < cutoffTime) continue;

          const ytLink = videoId ? `https://www.youtube.com/watch?v=${videoId}` : "";
          if (title && ytLink && !seenLinks.has(ytLink)) {
            seenLinks.add(ytLink);
            results.push({
              source: "中央社",
              tag: "影音新聞",
              title,
              summary: cleanYtDescription(rawDesc),
              link: "",
              youtube: ytLink,
              time: isNaN(pubTime) ? Date.now() : pubTime
            });
          }
        }
      } catch (e) {}
    })();

    // 3. 公視新聞列表
    const ptsTask = (async () => {
      for (const pageUrl of ["https://news.pts.org.tw/dailynews", "https://news.pts.org.tw/"]) {
        try {
          const res = await fetch(pageUrl, {
            headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" }
          });
          if (!res.ok) continue;
          const html = await res.text();
          const matches = [...html.matchAll(/<a[^>]+href=["'](?:https?:\/\/news\.pts\.org\.tw)?(\/article\/\d+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
          for (const m of matches) {
            const fullLink = "https://news.pts.org.tw" + m[1];
            const innerHtml = m[2];
            const titleAttr = innerHtml.match(/title=["']([^"']+)["']/)?.[1] || "";
            const headingText = innerHtml.match(/<h[1-5][^>]*>([\s\S]*?)<\/h[1-5]>/i)?.[1] || "";
            const title = cleanText(headingText || titleAttr || innerHtml);
            if (title.length >= 8 && !seenLinks.has(fullLink)) {
              seenLinks.add(fullLink);
              results.push({
                source: "公視新聞",
                tag: "本週焦點",
                title,
                summary: "",
                link: fullLink,
                youtube: "",
                time: Date.now()
              });
            }
          }
        } catch (e) {}
      }
    })();

    await Promise.all([reporterTask, cnaYoutubeTask, ptsTask]);
    results.sort((a, b) => b.time - a.time);
    return new Response(JSON.stringify(results.map(({ time, ...rest }) => rest)), { headers: corsHeaders });
  }
};
