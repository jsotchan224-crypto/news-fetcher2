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

    const cleanYtDescription = (raw) => {
      const lines = raw
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(l =>
          l.length > 0 &&
          !l.startsWith("#") &&
          !/訂閱|官方網站|Facebook|Instagram|Line|App|看更多|新聞稿|完整報導|詳細新聞內容|公視新聞網|https?:\/\//i.test(l)
        );
      return formatLongSummary(lines.join(" "));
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

      return formatLongSummary(paragraphs.slice(0, 8).join(" "));
    };

    // ========== 模式 A：針對單一網址抓取 200～400 字完整內文摘要 ==========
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
          const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
          const unescapedDesc = descMatch ? JSON.parse(`"${descMatch[1]}"`) : "";

          // 1. 優先從公視影片說明欄抓出對應的「公視新聞網」文章網址 (news.pts.org.tw/article/...)
          const ptsArticleMatch = unescapedDesc.match(/https?:\/\/news\.pts\.org\.tw\/article\/\d+/);
          if (ptsArticleMatch) {
            const artRes = await fetch(ptsArticleMatch[0], {
              headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" }
            });
            if (artRes.ok) {
              const artSummary = extractArticleSummary(await artRes.text());
              if (artSummary.length >= 120) {
                return new Response(JSON.stringify({ summary: artSummary, link: ptsArticleMatch[0] }), { headers: corsHeaders });
              }
            }
          }

          // 2. 若說明欄沒附網址，用影片標題去公視新聞網搜尋對應文字報導
          const pageTitle = cleanText(titleMatch?.[1] || "")
            .replace(/\s*[-｜|]\s*(?:公視新聞網|PTS).*$/i, "")
            .replace(/\s*-\s*YouTube$/i, "");
          if ((html.includes("公視") || html.includes("PTS")) && pageTitle.length >= 6) {
            const keyword = pageTitle.split(/[｜|]/)[0].trim().slice(0, 18);
            const searchRes = await fetch(`https://news.pts.org.tw/search/${encodeURIComponent(keyword)}`, {
              headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" }
            });
            if (searchRes.ok) {
              const searchHtml = await searchRes.text();
              const firstLink = searchHtml.match(/href=["'](https?:\/\/news\.pts\.org\.tw\/article\/\d+|\/article\/\d+)["']/i)?.[1];
              if (firstLink) {
                const fullPtsUrl = firstLink.startsWith("http") ? firstLink : "https://news.pts.org.tw" + firstLink;
                const artRes = await fetch(fullPtsUrl, {
                  headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" }
                });
                if (artRes.ok) {
                  const artSummary = extractArticleSummary(await artRes.text());
                  if (artSummary.length >= 120) {
                    return new Response(JSON.stringify({ summary: artSummary, link: fullPtsUrl }), { headers: corsHeaders });
                  }
                }
              }
            }
          }

          // 3. 退回使用清理後的 YouTube 影片說明欄
          return new Response(JSON.stringify({ summary: cleanYtDescription(unescapedDesc) }), { headers: corsHeaders });
        }

        return new Response(JSON.stringify({ summary: extractArticleSummary(html) }), { headers: corsHeaders });
      } catch (e) {
        return new Response(JSON.stringify({ summary: "", error: e.message }), { headers: corsHeaders });
      }
    }

    // ========== 模式 B：抓取本週（近 7 天）報導者文章 + 中央社 & 公視 4 分鐘以下 YouTube 影片 ==========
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

    // 共用 YouTube 搜尋函式（本週上傳 + 4 分鐘以下）
    const searchYtVideos = async (query, sourceName, ownerKeywords) => {
      try {
        const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&sp=EgYIAxABGAE%3D`;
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
        const ytData = JSON.parse(dataMatch[1]);

        const sections = ytData?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
        for (const sec of sections) {
          const items = sec?.itemSectionRenderer?.contents || [];
          for (const item of items) {
            const v = item?.videoRenderer || item?.richItemRenderer?.content?.videoRenderer;
            if (!v || !v.videoId) continue;

            const owner = v?.ownerText?.runs?.[0]?.text || "";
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
        }
      } catch (e) {}
    };

    // 平行抓取：報導者 + 中央社 YouTube + 公視新聞 YouTube（同時搜尋「公視新聞網」與「PTS 台灣公共電視」）
    await Promise.all([
      reporterTask,
      searchYtVideos("中央社", "中央社", ["中央社"]),
      searchYtVideos("公視新聞網", "公視新聞", ["公視", "PTS"]),
      searchYtVideos("PTS 台灣公共電視 新聞", "公視新聞", ["公視", "PTS"])
    ]);

    results.sort((a, b) => b.time - a.time);
    return new Response(JSON.stringify(results.map(({ time, ...rest }) => rest)), { headers: corsHeaders });
  }
};
