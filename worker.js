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

    // ========== 模式 A：針對單一新聞網址抓取 250～400 字完整內文摘要 ==========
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

        // 針對中央社、公視、報導者的內文區塊優先提取
        let articleScope = html;
        const mainMatch =
          html.match(/<div[^>]+class=["'][^"']*(?:paragraph|post-article|article-body|story-body)[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<(?:div|section|footer)/i) ||
          html.match(/<article[^>]*>([\s\S]*?)<\/article>/i);
        if (mainMatch) articleScope = mainMatch[1];

        // 擷取所有正文段落 <p>（同時相容公視用 <br> 斷行的情況）
        const rawBlocks = articleScope.includes("<p")
          ? [...articleScope.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)].map(m => m[1])
          : articleScope.split(/<br\s*\/?>/gi);

        const paragraphs = rawBlocks
          .map(p => cleanText(p))
          .filter(p =>
            p.length >= 20 &&
            !/訂閱|版權所有|延伸閱讀|看更多|點我看|相關新聞|記者.*報導$|編輯：|攝影：|圖片來源/.test(p)
          );

        const combined = paragraphs.slice(0, 8).join(" ");
        const summary = formatLongSummary(combined);
        return new Response(JSON.stringify({ summary }), { headers: corsHeaders });
      } catch (e) {
        return new Response(JSON.stringify({ summary: "", error: e.message }), { headers: corsHeaders });
      }
    }

    // ========== 模式 B：抓取本週（近 7 天）新聞列表 ==========
    const cutoffTime = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const feeds = [
      { source: "報導者", defaultTag: "深度專題", url: "https://www.twreporter.org/a/rss2.xml" },
      { source: "中央社", defaultTag: "政治", url: "https://feeds.feedburner.com/rsscna/politics" },
      { source: "中央社", defaultTag: "國際", url: "https://feeds.feedburner.com/rsscna/intworld" },
      { source: "中央社", defaultTag: "兩岸", url: "https://feeds.feedburner.com/rsscna/mainland" },
      { source: "中央社", defaultTag: "產經", url: "https://feeds.feedburner.com/rsscna/finance" },
      { source: "中央社", defaultTag: "證券", url: "https://feeds.feedburner.com/rsscna/stock" },
      { source: "中央社", defaultTag: "科技", url: "https://feeds.feedburner.com/rsscna/technology" },
      { source: "中央社", defaultTag: "生活", url: "https://feeds.feedburner.com/rsscna/lifehealth" },
      { source: "中央社", defaultTag: "社會", url: "https://feeds.feedburner.com/rsscna/social" },
      { source: "中央社", defaultTag: "地方", url: "https://feeds.feedburner.com/rsscna/local" },
      { source: "中央社", defaultTag: "文教", url: "https://feeds.feedburner.com/rsscna/educulture" },
      { source: "中央社", defaultTag: "運動", url: "https://feeds.feedburner.com/rsscna/sport" },
      { source: "中央社", defaultTag: "娛樂", url: "https://feeds.feedburner.com/rsscna/stars" }
    ];

    const results = [];
    const seenLinks = new Set();

    const rssTask = Promise.all(feeds.map(async (feed) => {
      try {
        const res = await fetch(feed.url, { headers: { "User-Agent": "Mozilla/5.0" } });
        if (!res.ok) return;
        const xml = await res.text();
        const items = [...xml.matchAll(/<(?:item|entry)>([\s\S]*?)<\/(?:item|entry)>/g)];

        for (const m of items) {
          const block = m[1];
          const title = cleanText(block.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1] || "");
          const link = (
            block.match(/<link[^>]*href=["']([^"']+)["']/)?.[1] ||
            block.match(/<link[^>]*>([\s\S]*?)<\/link>/)?.[1] || ""
          ).trim();
          const rawDesc =
            block.match(/<content:encoded[^>]*>([\s\S]*?)<\/content:encoded>/)?.[1] ||
            block.match(/<description[^>]*>([\s\S]*?)<\/description>/)?.[1] || "";
          const rawCat = cleanText(
            block.match(/<category[^>]*term=["']([^"']+)["']/)?.[1] ||
            block.match(/<category[^>]*>([\s\S]*?)<\/category>/)?.[1] || ""
          );
          const dateStr = (
            block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ||
            block.match(/<published>([\s\S]*?)<\/published>/)?.[1] ||
            block.match(/<updated>([\s\S]*?)<\/updated>/)?.[1] || ""
          ).trim();

          const pubTime = dateStr ? Date.parse(dateStr) : Date.now();
          if (!isNaN(pubTime) && pubTime < cutoffTime) continue;

          if (title && link && !seenLinks.has(link)) {
            seenLinks.add(link);
            results.push({
              source: feed.source,
              tag: rawCat || feed.defaultTag,
              title,
              summary: formatLongSummary(rawDesc),
              link,
              time: isNaN(pubTime) ? Date.now() : pubTime
            });
          }
        }
      } catch (e) {}
    }));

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
                time: Date.now()
              });
            }
          }
        } catch (e) {}
      }
    })();

    await Promise.all([rssTask, ptsTask]);
    results.sort((a, b) => b.time - a.time);
    return new Response(JSON.stringify(results.map(({ time, ...rest }) => rest)), { headers: corsHeaders });
  }
};
