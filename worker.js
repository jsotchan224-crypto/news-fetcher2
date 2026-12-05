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
      if (text.length <= 400) return text;
      const cut = text.slice(0, 400);
      const lastPeriod = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("！"), cut.lastIndexOf("？"));
      return lastPeriod >= 200 ? cut.slice(0, lastPeriod + 1) : cut.slice(0, 398) + "…";
    };

    const cleanYtDescription = (raw) => {
      const lines = raw
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(l =>
          l.length >= 8 &&
          !l.startsWith("#") &&
          !/訂閱|官方網站|Facebook|Instagram|Line|App|看更多|新聞稿|完整報導|詳細新聞內容|公視新聞網|記者.*報導|https?:\/\//i.test(l)
        );
      let acc = "";
      for (const line of lines) {
        acc = acc ? acc + " " + line : line;
        if (acc.length >= 260) break;
      }
      return formatLongSummary(acc);
    };

    const parseDurationSeconds = (durationStr) => {
      if (!durationStr || !durationStr.includes(":")) return Infinity;
      const parts = durationStr.trim().split(":").map(Number);
      if (parts.some(isNaN)) return Infinity;
      if (parts.length === 2) return parts[0] * 60 + parts[1];
      if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
      return Infinity;
    };

    const extractArticleSummary = (html) => {
      const cleanedHtml = html
        .replace(/<header[\s\S]*?<\/header>/gi, " ")
        .replace(/<footer[\s\S]*?<\/footer>/gi, " ")
        .replace(/<nav[\s\S]*?<\/nav>/gi, " ")
        .replace(/<aside[\s\S]*?<\/aside>/gi, " ");

      const rawBlocks = [...cleanedHtml.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map(m => m[1]);
      const paragraphs = rawBlocks
        .map(p => cleanText(p))
        .filter(p =>
          p.length >= 18 &&
          !/訂閱|版權所有|延伸閱讀|看更多|點我看|相關新聞|記者.*報導$|編輯：|攝影：|圖片來源/.test(p)
        );

      let combined = "";
      for (const p of paragraphs) {
        combined = combined ? combined + " " + p : p;
        if (combined.length >= 260) break;
      }
      return formatLongSummary(combined);
    };

    const collectVideoRenderers = (obj, list = []) => {
      if (!obj || typeof obj !== "object") return list;
      if (obj.videoRenderer && obj.videoRenderer.videoId) {
        list.push(obj.videoRenderer);
      }
      for (const key of Object.keys(obj)) {
        collectVideoRenderers(obj[key], list);
      }
      return list;
    };

    const getYtChannelName = (v) => {
      return (
        v?.ownerText?.runs?.[0]?.text ||
        v?.longBylineText?.runs?.[0]?.text ||
        v?.shortBylineText?.runs?.[0]?.text ||
        ""
      );
    };

    // ========== 模式 A：點選單則新聞時，抓取 200～400 字完整內文摘要 ==========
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

        if (targetUrl.includes("youtube.com/watch")) {
          const descMatch = html.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
          const unescapedDesc = descMatch ? JSON.parse(`"${descMatch[1]}"`) : "";
          const ptsLinkMatch = unescapedDesc.match(/https?:\/\/news\.pts\.org\.tw\/article\/\d+/);
          let summary = cleanYtDescription(unescapedDesc);

          // 若 YouTube 說明欄太短但附有公視新聞網連結，自動補抓該篇新聞內文直到 200～400 字
          if (summary.length < 200 && ptsLinkMatch) {
            try {
              const artRes = await fetch(ptsLinkMatch[0], {
                headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" }
              });
              if (artRes.ok) {
                const artSummary = extractArticleSummary(await artRes.text());
                if (artSummary.length > summary.length) summary = artSummary;
              }
            } catch (e) {}
          }

          return new Response(
            JSON.stringify({
              summary,
              link: ptsLinkMatch ? ptsLinkMatch[0] : ""
            }),
            { headers: corsHeaders }
          );
        }

        return new Response(JSON.stringify({ summary: extractArticleSummary(html) }), { headers: corsHeaders });
      } catch (e) {
        return new Response(JSON.stringify({ summary: "", error: e.message }), { headers: corsHeaders });
      }
    }

    // ========== 模式 B：抓取本週（近 7 天）新聞與 4 分鐘以下影片 ==========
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

    // 2. YouTube 頻道官方 RSS（公視新聞網 PNN: UCexpzYDEnfmAvPSfG4xbcjA）
    const ptsRssTask = (async () => {
      try {
        const res = await fetch("https://www.youtube.com/feeds/videos.xml?channel_id=UCexpzYDEnfmAvPSfG4xbcjA", {
          headers: { "User-Agent": "Mozilla/5.0" }
        });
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
          // 排除整點新聞大直播（標題通常含 LIVE 或 整點新聞）
          if (/LIVE|直播|整點新聞|晚間新聞完整版/i.test(title)) continue;

          const ytLink = videoId ? `https://www.youtube.com/watch?v=${videoId}` : "";
          if (title && ytLink && !seenLinks.has(ytLink)) {
            seenLinks.add(ytLink);
            results.push({
              source: "公視新聞",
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

    // 3. YouTube 搜尋抓取（中央社 + 公視新聞備援，限定本週上傳且 <= 4 分鐘）
    const fetchYoutubeSearch = async (query, sourceName, ownerKeywords) => {
      try {
        const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgIIAw%3D%3D`;
        const res = await fetch(searchUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            "Accept-Language": "zh-TW,zh;q=0.9"
          }
        });
        if (!res.ok) return;
        const html = await res.text();
        const dataMatch = html.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});<\/script>/);
        if (!dataMatch) return;
        const videos = collectVideoRenderers(JSON.parse(dataMatch[1]));

        for (const v of videos) {
          const owner = getYtChannelName(v);
          if (!ownerKeywords.some(k => owner.includes(k))) continue;

          const lengthText = v?.lengthText?.simpleText || "";
          if (parseDurationSeconds(lengthText) > 240) continue;

          const title = (v?.title?.runs?.[0]?.text || "").trim();
          const ytLink = `https://www.youtube.com/watch?v=${v.videoId}`;
          const snippet = (v?.detailedMetadataSnippets?.[0]?.snippetText?.runs || []).map(r => r.text).join("");

          if (title && !seenLinks.has(ytLink)) {
            seenLinks.add(ytLink);
            results.push({
              source: sourceName,
              tag: `影音(${lengthText})`,
              title,
              summary: cleanText(snippet),
              link: "",
              youtube: ytLink,
              time: Date.now()
            });
          }
        }
      } catch (e) {}
    };

    await Promise.all([
      reporterTask,
      ptsRssTask,
      fetchYoutubeSearch("中央社", "中央社", ["中央社"]),
      fetchYoutubeSearch("公視新聞", "公視新聞", ["公視", "PTS"])
    ]);

    results.sort((a, b) => b.time - a.time);
    return new Response(JSON.stringify(results.map(({ time, ...rest }) => rest)), { headers: corsHeaders });
  }
};
