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

    const decodeEntities = (str) => {
      const named = { nbsp: " ", amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", hellip: "…", mdash: "—", ndash: "–", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", middot: "·" };
      return str.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
        if (e[0] !== "#") return named[e.toLowerCase()] ?? m;
        const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
        return code <= 0x10ffff ? String.fromCodePoint(code) : m;
      });
    };

    const stripTags = (str) => str
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<\/?[a-z!][^>]*>/gi, " ");

    // 先去標籤、解碼，再去一次標籤（RSS 常把 HTML 編碼後放進內文）
    const cleanText = (raw) => {
      const once = stripTags(raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1"));
      return decodeEntities(stripTags(decodeEntities(once))).replace(/\s+/g, " ").trim();
    };

    // 只允許抓這些網站，避免 Worker 被別人當成代理使用
    const ALLOWED = ["twreporter.org", "cna.com.tw", "pts.org.tw", "youtube.com"];
    const isAllowed = (u) => {
      try {
        const { protocol, hostname } = new URL(u);
        return protocol === "https:" && ALLOWED.some(d => hostname === d || hostname.endsWith("." + d));
      } catch (e) {
        return false;
      }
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
        .map(l => l.replace(/^（中央社[^）]{1,25}）/, "").trim())
        .filter(l =>
          l.length >= 6 &&
          !l.startsWith("#") &&
          !/訂閱|官方網站|Facebook|Instagram|\bLine\b|\bApp\b|看更多|新聞稿|完整報導|詳細新聞內容|公視新聞網|支持公視|更多新聞|https?:\/\//i.test(l)
        );
      let acc = "";
      for (const line of lines) {
        if (/^(?:記者|攝影|編輯)[／：:].{1,15}$/.test(line)) continue;
        acc = acc ? acc + " " + line : line;
        if (acc.length >= 280) break;
      }
      return formatLongSummary(acc);
    };

    const extractYtCaptions = async (html) => {
      try {
        const capMatch = html.match(/"captionTracks":\s*(\[[\s\S]*?\])/);
        if (!capMatch) return "";
        const tracks = JSON.parse(capMatch[1]);
        const track =
          tracks.find(t => /zh-Hant|zh-TW/i.test(t.languageCode)) ||
          tracks.find(t => /zh/i.test(t.languageCode)) ||
          tracks[0];
        if (!track || !track.baseUrl) return "";

        const capRes = await fetch(track.baseUrl + "&fmt=srv1", {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            "Referer": "https://www.youtube.com/"
          }
        });
        if (!capRes.ok) return "";
        const capXml = await capRes.text();
        const texts = [...capXml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/g)]
          .map(m => cleanText(m[1]))
          .filter(Boolean);

        let joined = "";
        for (const t of texts) {
          joined = joined ? joined + "，" + t : t;
          if (joined.length >= 360) break;
        }
        return joined ? joined + "。" : "";
      } catch (e) {
        return "";
      }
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

      // 優先鎖定中央社與報導者正文區塊
      const scopeMatch = cleanedHtml.match(/<div[^>]+class=["'][^"']*(?:paragraph|article-body|story-body)[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<(?:div|section|aside)/i);

      const fromHtml = (part) => {
        const paragraphs = [...part.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
          .map(m => cleanText(m[1]).replace(/^（中央社[^）]{1,25}）/, "").trim())
          .filter(p =>
            p.length >= 18 &&
            !/訂閱|版權所有|延伸閱讀|看更多|點我看|相關新聞|記者.*報導$|編輯：|攝影：|圖片來源|本網站之文字|禁止轉載/.test(p)
          );
        let combined = "";
        for (const p of paragraphs) {
          combined = combined ? combined + " " + p : p;
          if (combined.length >= 280) break;
        }
        return formatLongSummary(combined);
      };

      let summary = scopeMatch ? fromHtml(scopeMatch[1]) : "";
      // 正文區塊抓到太少時，改掃整頁
      if (summary.length < 100) {
        const whole = fromHtml(cleanedHtml);
        if (whole.length > summary.length) summary = whole;
      }
      // 仍太少時，用網頁自帶的描述
      if (summary.length < 100) {
        const meta = html.match(/<meta[^>]+(?:property|name)=["'](?:og:)?description["'][^>]*?content=(["'])([\s\S]*?)\1/i);
        const desc = meta ? formatLongSummary(meta[2]) : "";
        if (desc.length > summary.length) summary = desc;
      }
      return summary;
    };

    // 直接透過中央社官方 RSS 庫精準配對對應新聞文章並抓滿 200～400 字
    const fetchCnaWebSummary = async (videoTitle, unescapedDesc) => {
      try {
        // 1. 先檢查影片說明欄是否已附有 cna.com.tw 文章網址
        const directCnaUrl = unescapedDesc.match(/https?:\/\/www\.cna\.com\.tw\/news\/[^\s"'<>]+/i)?.[0];
        if (directCnaUrl) {
          const artRes = await fetch(directCnaUrl, {
            headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" }
          });
          if (artRes.ok) {
            const sum = extractArticleSummary(await artRes.text());
            if (sum.length >= 180) return sum;
          }
        }

        // 2. 清理影片標題並提取核心關鍵字（拆成 2～4 字詞組比對）
        const cleanTitle = videoTitle
          .replace(/\s*[-｜|]\s*(?:中央社|CNA).*$/i, "")
          .replace(/【[^】]+】/g, " ")
          .replace(/[｜|／/「」『』？?！!、，,：:]/g, " ")
          .trim();
        const tokens = cleanTitle.split(/\s+/).filter(t => t.length >= 2);
        if (tokens.length === 0) return "";

        const cnaFeeds = [
          "https://feeds.feedburner.com/rsscna/politics",
          "https://feeds.feedburner.com/rsscna/intworld",
          "https://feeds.feedburner.com/rsscna/mainland",
          "https://feeds.feedburner.com/rsscna/finance",
          "https://feeds.feedburner.com/rsscna/technology",
          "https://feeds.feedburner.com/rsscna/lifehealth",
          "https://feeds.feedburner.com/rsscna/social",
          "https://feeds.feedburner.com/rsscna/local",
          "https://feeds.feedburner.com/rsscna/educulture"
        ];

        let bestMatch = null;
        let bestScore = 0;

        await Promise.all(cnaFeeds.map(async (feedUrl) => {
          try {
            const res = await fetch(feedUrl, { headers: { "User-Agent": "Mozilla/5.0" } });
            if (!res.ok) return;
            const xml = await res.text();
            const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)];
            for (const m of items) {
              const block = m[1];
              const itemTitle = cleanText(block.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1] || "");
              const itemLink = (block.match(/<link[^>]*>([\s\S]*?)<\/link>/)?.[1] || "").trim();
              const itemDesc = cleanText(block.match(/<description[^>]*>([\s\S]*?)<\/description>/)?.[1] || "");

              // 計算標題重疊字元分數
              let score = 0;
              for (const tk of tokens) {
                if (itemTitle.includes(tk)) score += tk.length;
              }
              // 至少要有連續 4 個字以上重疊才算同一則新聞
              if (score > bestScore && score >= 4 && itemLink) {
                bestScore = score;
                bestMatch = { link: itemLink, desc: itemDesc };
              }
            }
          } catch (e) {}
        }));

        if (bestMatch) {
          const artRes = await fetch(bestMatch.link, {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
              "Accept-Language": "zh-TW,zh;q=0.9"
            }
          });
          if (artRes.ok) {
            const fullSum = extractArticleSummary(await artRes.text());
            if (fullSum.length >= 180) return fullSum;
          }
          if (bestMatch.desc.length >= 100) return formatLongSummary(bestMatch.desc);
        }

        return "";
      } catch (e) {
        return "";
      }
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

    // ========== 模式 A：點選單則新聞／影片時，抓取 200～400 字完整摘要 ==========
    if (targetUrl) {
      if (!isAllowed(targetUrl)) {
        return new Response(JSON.stringify({ summary: "", error: "不支援的網址" }), { status: 400, headers: corsHeaders });
      }
      try {
        const res = await fetch(targetUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
            "Accept-Language": "zh-TW,zh;q=0.9"
          }
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
        if (!isAllowed(res.url || targetUrl)) throw new Error("轉址到不支援的網站");
        const html = await res.text();

        if (targetUrl.includes("youtube.com/watch")) {
          const descMatch = html.match(/"shortDescription":"((?:[^"\\]|\\.)*)"/);
          const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/i);
          const videoTitle = cleanText(titleMatch?.[1] || "").replace(/\s*-\s*YouTube$/i, "");
          const unescapedDesc = descMatch ? JSON.parse(`"${descMatch[1]}"`) : "";

          // 1. 先從影片說明欄擷取
          let summary = cleanYtDescription(unescapedDesc);

          // 2. 若為中央社影片且不足 200 字，優先從中央社官方 RSS 庫配對對應全文抓滿 200～400 字
          if (summary.length < 200 && (html.includes("中央社") || html.includes("CNA"))) {
            const cnaSum = await fetchCnaWebSummary(videoTitle, unescapedDesc);
            if (cnaSum.length > summary.length) {
              summary = cnaSum;
            }
          }

          // 3. 若仍不足 200 字，擷取影片字幕軌道補齊
          if (summary.length < 200) {
            const captionText = await extractYtCaptions(html);
            if (captionText) {
              const merged = summary ? `${summary} ${captionText}` : captionText;
              summary = formatLongSummary(merged);
            }
          }

          return new Response(JSON.stringify({ summary }), { headers: corsHeaders });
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
          const dateStr = (block.match(/<(?:pubDate|published|updated)>([\s\S]*?)<\//)?.[1] || "").trim();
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

    // 2. 公視新聞網 YouTube 官方頻道 RSS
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
