export default {
  async fetch(request) {
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Content-Type": "application/json; charset=utf-8"
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

    // 報導者、中央社（政治/國際/財經/科技）、公視新聞 RSS
    const feeds = [
      { source: "報導者", defaultTag: "深度專題", url: "https://www.twreporter.org/a/rss2.xml", limit: 10 },
      { source: "中央社", defaultTag: "國際", url: "https://feeds.feedburner.com/rsscna/intworld", limit: 5 },
      { source: "中央社", defaultTag: "政治", url: "https://feeds.feedburner.com/rsscna/politics", limit: 4 },
      { source: "中央社", defaultTag: "財經", url: "https://feeds.feedburner.com/rsscna/finance", limit: 4 },
      { source: "中央社", defaultTag: "科技", url: "https://feeds.feedburner.com/rsscna/technology", limit: 4 },
      { source: "公視新聞", defaultTag: "焦點", url: "https://news.pts.org.tw/xml/newsfeed.xml", limit: 12 }
    ];

    // 清理 HTML 標籤與多餘空白，擷取前 120 字作為摘要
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
        const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, feed.limit);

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
      } catch (e) {
        // 單一來源連線異常時略過，不影響其他新聞
      }
    }));

    return new Response(JSON.stringify(results), { headers: corsHeaders });
  }
};
