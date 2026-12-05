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

    const cleanSummary = (raw) => {
      const text = cleanText(raw);
      return text.length > 120 ? text.slice(0, 120) + "…" : text;
    };

    const results = [];
    const seenLinks = new Set();

    // 任務 A：平行抓取報導者與中央社全分類 RSS
    const rssTask = Promise.all(feeds.map(async (feed) => {
      try {
        const res = await fetch(feed.url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; NewsWeeklyBot/1.0)",
            "Accept": "application/rss+xml, application/xml, text/xml, */*"
          }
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
            block.match(/<description[^>]*>([\s\S]*?)<\/description>/)?.[1] ||
            block.match(/<summary[^>]*>([\s\S]*?)<\/summary>/)?.[1] ||
            block.match(/<content[^>]*>([\s\S]*?)<\/content>/)?.[1] || "";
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
              summary: cleanSummary(rawDesc),
              link,
              time: isNaN(pubTime) ? Date.now() : pubTime
            });
          }
        }
      } catch (e) {}
    }));

    // 任務 B：抓取公視新聞（同時抓即時新聞頁與首頁，支援相對路徑 /article/數字）
    const ptsTask = (async () => {
      const ptsPages = [
        "https://news.pts.org.tw/dailynews",
        "https://news.pts.org.tw/"
      ];
      for (const pageUrl of ptsPages) {
        try {
          const res = await fetch(pageUrl, {
            headers: {
              "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
              "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
              "Accept-Language": "zh-TW,zh;q=0.9"
            }
          });
          if (!res.ok) continue;
          const html = await res.text();

          // 同時匹配 href="/article/838719" 與 href="https://news.pts.org.tw/article/838719"
          const matches = [...html.matchAll(/<a[^>]+href=["'](?:https?:\/\/news\.pts\.org\.tw)?(\/article\/\d+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
          for (const m of matches) {
            const fullLink = "https://news.pts.org.tw" + m[1];
            const innerHtml = m[2];
            // 優先取 title 屬性或 <h2>/<h3> 內的文字，否則取 <a> 內純文字
            const titleAttr = innerHtml.match(/title=["']([^"']+)["']/)?.[1] || "";
            const headingText = innerHtml.match(/<h[1-5][^>]*>([\s\S]*?)<\/h[1-5]>/i)?.[1] || "";
            const title = cleanText(headingText || titleAttr || innerHtml);

            // 過濾掉純圖片連結或太短的導覽字眼（如「詳細內容」）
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

    // 依時間由新到舊排序
    results.sort((a, b) => b.time - a.time);
    const output = results.map(({ time, ...rest }) => rest);

    return new Response(JSON.stringify(output), { headers: corsHeaders });
  }
};
