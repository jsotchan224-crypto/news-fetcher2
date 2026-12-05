export default {
  async fetch(request) {
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Content-Type": "application/json; charset=utf-8"
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

    // 計算「本週（近 7 天）」的時間門檻（毫秒）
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
      { source: "中央社", defaultTag: "娛樂", url: "https://feeds.feedburner.com/rsscna/stars" },

      // 3. 公視新聞（RSS 來源）
      { source: "公視新聞", defaultTag: "焦點", url: "https://news.pts.org.tw/xml/newsfeed.xml" }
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

    // 抓取所有 RSS（相容 <item> 與 <entry>）
    await Promise.all(feeds.map(async (feed) => {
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

          // 日期過濾：只保留本週（近 7 天內）的新聞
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

    // 公視新聞備援機制：如果公視 RSS 被擋或沒抓到，直接從公視即時新聞網頁抓取最新報導（都是當天／本週最新）
    const hasPts = results.some(r => r.source === "公視新聞");
    if (!hasPts) {
      try {
        const ptsRes = await fetch("https://news.pts.org.tw/dailynews", {
          headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" }
        });
        if (ptsRes.ok) {
          const html = await ptsRes.text();
          // 擷取公視即時新聞連結與標題
          const articleMatches = [...html.matchAll(/<a[^>]+href=["'](https:\/\/news\.pts\.org\.tw\/article\/\d+)["'][^>]*>([\s\S]*?)<\/a>/g)];
          for (const m of articleMatches) {
            const link = m[1].trim();
            const title = cleanText(m[2]);
            // 過濾掉太短的按鈕文字（如「閱讀更多」）
            if (title.length >= 8 && !seenLinks.has(link)) {
              seenLinks.add(link);
              results.push({
                source: "公視新聞",
                tag: "即時新聞",
                title,
                summary: "",
                link,
                time: Date.now()
              });
            }
          }
        }
      } catch (e) {}
    }

    // 依發布時間由新到舊排序，並移除內部排序用的 time 欄位
    results.sort((a, b) => b.time - a.time);
    const output = results.map(({ time, ...rest }) => rest);

    return new Response(JSON.stringify(output), { headers: corsHeaders });
  }
};
