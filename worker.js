export default {
  async fetch(request) {
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Content-Type": "application/json; charset=utf-8"
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

    // 本週（近 7 天）時間門檻
    const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
    const cutoffTime = Date.now() - SEVEN_DAYS_MS;

    const feeds = [
      // 1. 報導者
      { source: "報導者", defaultTag: "深度專題", url: "https://www.twreporter.org/a/rss2.xml" },

      // 2. 中央社（全分類）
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

    const cleanText = (raw) => {
      return raw
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;|&amp;|&quot;|&#39;|&lt;|&gt;/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    };

    // 將文字整理成 200～400 字左右，並在句號處自然收尾
    const formatLongSummary = (rawText) => {
      const text = cleanText(rawText);
      if (text.length <= 360) return text;
      const cut = text.slice(0, 380);
      const lastPeriod = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("！"), cut.lastIndexOf("？"));
      return lastPeriod >= 200 ? cut.slice(0, lastPeriod + 1) : cut + "…";
    };

    const results = [];
    const seenLinks = new Set();

    // 任務 A：抓取報導者與中央社全分類 RSS
    const rssTask = Promise.all(feeds.map(async (feed) => {
      try {
        const res = await fetch(feed.url, {
          headers: { "User-Agent": "Mozilla/5.0 (compatible; NewsWeeklyBot/1.0)" }
        });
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
            block.match(/<content[^>]*>([\s\S]*?)<\/content>/)?.[1] ||
            block.match(/<description[^>]*>([\s\S]*?)<\/description>/)?.[1] ||
            block.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1] || "";
          const rawCat = cleanText(
            block.match(/<category[^>]*term=["']([^"']+)["']/)?.[1] ||
            block.match(/<category[^>]*>([\s\S]*?)<\/category>/)?.[1] || ""
          );
          const dateStr = (
            block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1] ||
            block.match(/<published>([\s\S]*?)<\/published>/)?.[1] ||
            block.match(/<updated>([\s\S]*?)<\/updated>/)?.[1] ||
            block.match(/<dc:date>([\s\S]*?)<\/dc:date>/)?.[1] || ""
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

    // 任務 B：抓取公視新聞列表
    const ptsTask = (async () => {
      const ptsPages = [
        "https://news.pts.org.tw/dailynews",
        "https://news.pts.org.tw/"
      ];
      for (const pageUrl of ptsPages) {
        try {
          const res = await fetch(pageUrl, {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
              "Accept-Language": "zh-TW,zh;q=0.9"
            }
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

    // 任務 C：針對摘要不足 200 字的新聞（包含公視新聞與中央社短摘要），自動進入內文補齊 200～400 字摘要
    const enrichSummary = async (item) => {
      if (item.summary && item.summary.length >= 200) return;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3500);
        const res = await fetch(item.link, {
          signal: controller.signal,
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36" }
        });
        clearTimeout(timer);
        if (!res.ok) return;
        const html = await res.text();

        // 抓取所有較長的正文 <p> 段落（過濾掉版權宣告、記者署名等短句）
        const paragraphs = [...html.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
          .map(m => cleanText(m[1]))
          .filter(p => p.length >= 25 && !/訂閱|版權所有|延伸閱讀|看更多|記者.*報導$/.test(p));

        if (paragraphs.length > 0) {
          const combined = paragraphs.slice(0, 5).join(" ");
          if (combined.length > item.summary.length) {
            item.summary = formatLongSummary(combined);
          }
        }
      } catch (e) {}
    };

    // 平行補齊前 45 則最新新聞的完整內文摘要（避免超過 Cloudflare 單次子請求上限）
    await Promise.all(results.slice(0, 45).map(enrichSummary));

    const output = results.map(({ time, ...rest }) => rest);
    return new Response(JSON.stringify(output), { headers: corsHeaders });
  }
};
