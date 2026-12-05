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
          !/訂閱中央社|官方網站|Facebook|Instagram|Line|App|看更多|新聞稿|完整報導|詳細新聞內容|記者.*報導|https?:\/\//i.test(l)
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
          !/訂閱|版權所有|延伸閱讀|看更多|點我看|相關新聞|記者.*報導$|編輯：|攝影：|圖片來源|公視新聞網|關鍵字|分享至|複製連結|字級大小/.test(p)
        );

      let combined = "";
      for (const p of paragraphs) {
        combined = combined ? combined + " " + p : p;
        if (combined.length >= 260) break;
      }

      if (combined.length < 180) {
        const metaDesc = cleanText(
          html.match(/<meta[^>]+(?:name|property)=["'](?:og:description|description)["'][^>]+content=["']([\s\S]*?)["']/i)?.[1] ||
          html.match(/<meta[^>]+content=["']([\s\S]*?)["'][^>]+(?:name|property)=["'](?:og:description|description)["']/i)?.[1] || ""
        );
        if (metaDesc.length > combined.length) {
          combined = metaDesc + (combined ? " " + combined : "");
        }
      }
      return formatLongSummary(combined);
    };

    const extractYoutubeUrl = (html) => {
      const normalized = html.replace(/\\\//g, "/");
      const ytMatch =
        normalized.match(/(?:youtube(?:-nocookie)?\.com\/(?:embed|v|shorts)\/|youtube\.com\/watch\?v=|youtu\.be\/)([\w-]{11})/i) ||
        normalized.match(/"embedUrl"\s*:\s*"[^"]*?([\w-]{11})"/i) ||
        normalized.match(/data-(?:video-)?id=["']([\w-]{11})["']/i);
      return ytMatch ? `https://www.youtube.com/watch?v=${ytMatch[1]}` : "";
    };

    const getYtChannelName = (v) => {
      return (
        v?.ownerText?.runs?.[0]?.text ||
        v?.longBylineText?.runs?.[0]?.text ||
        v?.shortBylineText?.runs?.[0]?.text ||
        ""
      );
    };

    // ========== 模式 A：點選單則新聞時，抓取 200～400 字完整內文摘要與 YouTube 影片 ==========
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
          return new Response(JSON.stringify({ summary: cleanYtDescription(unescapedDesc) }), { headers: corsHeaders });
        }

        const summary = extractArticleSummary(html);
        let youtube = extractYoutubeUrl(html);

        // 若公視文章頁內未直接嵌入 YouTube 連結，使用核心關鍵字搜尋公視 YouTube 頻道對應影片
        if (!youtube && targetUrl.includes("news.pts.org.tw")) {
          const rawTitle = cleanText(
            html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ||
            html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([\s\S]*?)["']/i)?.[1] || ""
          )
            .replace(/｜公視新聞網.*$/i, "")
            .replace(/【[^】]+】/g, " ")
            .replace(/[「」『』？?！!、，,：:]/g, " ")
            .trim();

          // 取前 10 個字作為核心關鍵字，命中率最高
          const coreKeyword = rawTitle.split(/\s+/)[0].slice(0, 10);
          if (coreKeyword.length >= 4) {
            // 加上 sp=EgIIAw%3D%3D（本週上傳），不強制限縮短片參數避免漏掉 4 分鐘出頭的新聞
            const ytSearchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent("公視新聞 " + coreKeyword)}&sp=EgIIAw%3D%3D`;
            const ytRes = await fetch(ytSearchUrl, {
              headers: {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
                "Accept-Language": "zh-TW,zh;q=0.9"
              }
            });
            if (ytRes.ok) {
              const ytHtml = await ytRes.text();
              const dataMatch = ytHtml.match(/var ytInitialData\s*=\s*(\{[\s\S]*?\});<\/script>/);
              if (dataMatch) {
                const ytData = JSON.parse(dataMatch[1]);
                const sections = ytData?.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
                for (const sec of sections) {
                  const items = sec?.itemSectionRenderer?.contents || [];
                  for (const item of items) {
                    const v = item?.videoRenderer || item?.richItemRenderer?.content?.videoRenderer;
                    if (!v?.videoId) continue;
                    const owner = getYtChannelName(v);
                    const lengthText = v?.lengthText?.simpleText || "";
                    // 確認為公視/PTS 官方頻道，且非整點新聞大直播（<= 300 秒）
                    if ((owner.includes("公視") || owner.includes("PTS")) && parseDurationSeconds(lengthText) <= 300) {
                      youtube = `https://www.youtube.com/watch?v=${v.videoId}`;
                      break;
                    }
                  }
                  if (youtube) break;
                }
              }
            }
          }
        }

        return new Response(JSON.stringify({ summary, youtube }), { headers: corsHeaders });
      } catch (e) {
        return new Response(JSON.stringify({ summary: "", error: e.message }), { headers: corsHeaders });
      }
    }

    // ========== 模式 B：抓取本週（近 7 天）新聞清單 ==========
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

    // 2. 中央社 YouTube（本週上傳 + 4 分鐘以下）
    const cnaYoutubeTask = (async () => {
      try {
        const searchUrl = "https://www.youtube.com/results?search_query=%E4%B8%AD%E5%A4%AE%E7%A4%BE&sp=EgYIAxABGAE%3D";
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

            const owner = getYtChannelName(v);
            if (!owner.includes("中央社")) continue;

            const lengthText = v?.lengthText?.simpleText || "";
            if (parseDurationSeconds(lengthText) > 240) continue;

            const title = (v?.title?.runs?.[0]?.text || "").trim();
            const ytLink = `https://www.youtube.com/watch?v=${v.videoId}`;
            const snippet = (v?.detailedMetadataSnippets?.[0]?.snippetText?.runs || []).map(r => r.text).join("");

            if (title && !seenLinks.has(ytLink)) {
              seenLinks.add(ytLink);
              results.push({
                source: "中央社",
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
    })();

    // 3. 公視新聞網
    const ptsTask = (async () => {
      for (const pageUrl of ["https://news.pts.org.tw/dailynews", "https://news.pts.org.tw/"]) {
        try {
          const res = await fetch(pageUrl, {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
              "Accept-Language": "zh-TW,zh;q=0.9"
            }
          });
          if (!res.ok) continue;
          const html = await res.text();
          const matches = [...html.matchAll(/<a\b[^>]*href=["'](?:https?:\/\/news\.pts\.org\.tw)?(\/article\/\d+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
          for (const m of matches) {
            const fullLink = "https://news.pts.org.tw" + m[1];
            const fullTag = m[0];
            const innerHtml = m[2];
            const titleAttr = fullTag.match(/\btitle=["']([^"']+)["']/i)?.[1] || innerHtml.match(/\btitle=["']([^"']+)["']/i)?.[1] || "";
            const altAttr = innerHtml.match(/\balt=["']([^"']+)["']/i)?.[1] || "";
            const headingText = innerHtml.match(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i)?.[1] || "";
            const title = cleanText(headingText || titleAttr || altAttr || innerHtml);

            if (title.length >= 8 && !seenLinks.has(fullLink)) {
              seenLinks.add(fullLink);
              results.push({
                source: "公視新聞",
                tag: "公視報導",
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
