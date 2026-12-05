export default {
  async fetch(request) {
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Content-Type": "application/json; charset=utf-8"
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

    // 報導者、中央社全頻道、公視新聞全頻道 RSS
    const feeds = [
      // 1. 報導者（全站最新報導與專題）
      { source: "報導者", defaultTag: "深度專題", url: "https://www.twreporter.org/a/rss2.xml" },

      // 2. 中央社（全部分類 RSS）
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
      { source: "中央社", defaultTag: "娛樂", url: "https://feeds.feedburner.com/rsscna/stars" },

      // 3. 公視新聞（全站即時新聞總覽 RSS）
      { source: "公視新聞", defaultTag: "焦點", url: "https://news.pts.org.tw/xml/newsfeed.xml" }
    ];

    const cleanSummary = (raw) => {
      const text = raw
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;|&amp;|&quot;|&#39;|&lt;|&gt;/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      return text.length > 120 ? text.slice(0, 120) + "…" : text;
    };

    const results = [];
    const seenLinks = new Set();

    await Promise.all(feeds.map(async (feed) => {
      try {
        const res = await fetch(feed.url, { headers: { "User-Agent": "Mozilla/5.0" } });
        const xml = await res.text();
        // 不設數量上限，抓取該 RSS 回傳的所有新聞
        const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)];

        for (const m of items) {
          const block = m[1];
          const title = (block.match(/<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>/)?.[1] ||
                         block.match(/<title>([\s\S]*?)<\/title>/)?.[1] || "").trim();
          const link = (block.match(/<link>([\s\S]*?)<\/link>/)?.[1] || "").trim();
          const rawDesc = block.match(/<description>([\s\S]*?)<\/description>/)?.[1] || "";
          const rawCat = (block.match(/<category><!\[CDATA\[([\s\S]*?)\]\]><\/category>/)?.[1] ||
                          block.match(/<category>([\s\S]*?)<\/category>/)?.[1] || "").trim();

          if (title && link && !seenLinks.has(link)) {
            seenLinks.add(link);
            results.push({
              source: feed.source,
              tag: rawCat || feed.defaultTag,
              title,
              summary: cleanSummary(rawDesc),
              link
            });
          }
        }
      } catch (e) {}
    }));

    return new Response(JSON.stringify(results), { headers: corsHeaders });
  }
};
