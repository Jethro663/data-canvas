import { BROWSER, e, n, source } from "./shared.mjs";

export default {
  id: "cache-aside",
  title: "Cache-aside",
  tagline: "Keep copies of popular answers close by, and know when they lie.",
  idea: `The product page is read a thousand times for every time it changes. Asking the database a thousand times for the same answer is a waste.

So the app keeps a **copy in a cache**, which is a fast store in memory. It looks there first. Only when the copy is missing does it ask the database, and then it leaves a copy for the next reader. The cache sits *beside* the database, not in front of it. The app does the walking.

The price: a copy can be **out of date**. The whole art is deciding how long that is okay.`,

  board: {
    nodes: [
      n("browser", "client", "Browser", [150, 0, 160, 60]),
      n("app", "service", "The shop", [140, 150, 180, 80], "looks in the cache first"),
      n("cache", "storage", "Cache", [0, 350, 170, 90], "copies, each with an expiry time"),
      n("db", "database", "Database", [290, 350, 170, 90], "the truth"),
    ],
    edges: [
      e("page", "browser>app", "bt", "GET /products/7"),
      e("look", "app>cache", "lt", "1. look here"),
      e("ask", "app>db", "rt", "2. or ask here"),
    ],
  },
  parts: {
    browser: BROWSER,
    app: "Does all the work: it looks, asks, stores the copy, and removes the copy when something changes. The cache and the database don't know about each other.",
    cache: "A fast key-value store in memory, such as Redis or Valkey. Treat everything in it as a copy that may vanish at any moment.",
    db: "The only place where the data is true. If the cache is wiped, nothing is lost.",
  },

  walks: [
    {
      title: "First reader, second reader",
      steps: [
        { at: ["browser", "page", "app"], text: "Somebody opens product 7." },
        { at: ["app", "look", "cache"], text: "The app asks the cache for `product:7`. Nothing there. That is a **miss**." },
        { at: ["app", "ask", "db"], text: "So it asks the database, which is slower but true." },
        { at: ["app", "look", "cache"], text: "It stores a copy that expires in about five minutes, and answers." },
        { at: ["browser", "page", "app", "look", "cache"], text: "The next reader gets the copy. That is a **hit**. The database never hears about it." },
      ],
    },
    {
      title: "The price changes",
      steps: [
        { at: ["app", "ask", "db"], text: "The owner changes a price. The app writes it to the **database first**." },
        { at: ["app", "look", "cache"], text: "Then it **deletes** the copy. It does not try to correct the copy. The next reader will fetch a fresh one." },
        { at: ["cache", "db"], text: "Why this order? Delete first, and a reader can slip in between, load the old price and store it again. Now the old price stays in the cache." },
        { at: ["cache"], text: "Even in the right order a slow reader can, rarely, put an old copy back. That is why every copy has an **expiry time**. It is the safety net for everything you forgot." },
      ],
    },
    {
      title: "A thousand readers miss at once",
      trouble: true,
      steps: [
        { at: ["cache"], text: "The copy of the most popular product expires, right in the middle of a sale." },
        { at: ["browser", "page", "app", "look", "cache"], text: "A thousand requests look in the cache in the same moment. All of them miss." },
        { at: ["app", "ask", "db"], text: "All of them ask the database the same question. This is called a **stampede**, or thundering herd." },
        { at: ["app"], text: "First fix: let **one** request fetch while the others wait a moment for its copy." },
        { at: ["cache"], text: "Second fix: add a little **randomness** to each expiry time, so popular copies don't all die together." },
      ],
    },
  ],

  flow: {
    title: "Reading with a cache",
    nodes: [
      n("start", "actor", "Need product 7", [90, 0, 160, 50]),
      n("hit", "decision", "In the cache?", [90, 100, 160, 110]),
      n("copy", "box", "Return the copy", [320, 120, 140, 70]),
      n("ask", "box", "Ask the database", [90, 260, 160, 60]),
      n("exists", "decision", "Found it?", [90, 370, 160, 110]),
      n("none", "box", "404: no such product", [320, 390, 140, 70]),
      n("store", "box", "Store a copy that expires", [90, 530, 160, 70]),
      n("done", "actor", "Return it", [90, 650, 160, 50]),
    ],
    edges: [
      e("f1", "start>hit", "bt"), e("f2", "hit>copy", "rl", "yes"), e("f3", "hit>ask", "bt", "no"), e("f4", "ask>exists", "bt"),
      e("f5", "exists>none", "rl", "no"), e("f6", "exists>store", "bt", "yes"), e("f7", "store>done", "bt"),
    ],
  },

  code: {
    title: "Read, and write",
    text: `const FIVE_MINUTES = 300

export async function getProduct(id) {
  const key = 'product:' + id
  const copy = await cache.get(key)
  if (copy) return JSON.parse(copy)          // hit

  const product = await db.product(id)       // miss
  if (product) {
    const ttl = FIVE_MINUTES + Math.floor(Math.random() * 60)
    await cache.set(key, JSON.stringify(product), { ttl })
  }
  return product
}

export async function changePrice(id, cents) {
  await db.setPrice(id, cents)               // the truth first
  await cache.delete('product:' + id)        // then drop the copy
}`,
  },

  use: ["The same things are read far more often than they change.", "You measured, and the database is the slow part.", "A copy that is a few minutes old hurts nobody."],
  avoid: ["You haven't looked for a missing index yet. That fix is free and never out of date.", "The number must be exact right now, such as the stock at checkout or an account balance.", "Nearly every request asks for something different. Then you only pay for misses."],
  breaks: [
    { what: "Old data stays.", fix: "Somebody changes a table and forgets the cache. Keep each write and its delete in one function, and give every copy an expiry time." },
    { what: "One customer sees another's data.", fix: "A personal page was stored under a shared key. Put the customer's id in the key, or don't cache personal things at all." },
    { what: "The cache dies and takes the database with it.", fix: "Every request is now a miss. Give cache calls a short time limit, and test once whether the database survives alone. If it doesn't, the cache is no longer optional, so run it like a database." },
  ],
  check: [
    { q: "Why delete the copy after a change, and not write the new value into it?", a: "Two changes at the same time could write their copies in the wrong order, and the older one would stay. After a delete, the next reader simply asks the database." },
    { q: "May checkout trust the cached stock?", a: "No. Show the cached number on the page, but let the database decide at the moment of buying, as in example 1." },
  ],
  sources: [
    source("Cache-Aside pattern", "Microsoft, Azure Architecture Center", "https://learn.microsoft.com/azure/architecture/patterns/cache-aside", "The pattern, the order of a write, and when not to use it."),
    source("Caching best practices", "Amazon Web Services", "https://aws.amazon.com/caching/best-practices/", "Expiry times, randomness and the thundering herd."),
    source("Caching patterns, in Database Caching Strategies Using Redis", "Amazon Web Services", "https://docs.aws.amazon.com/whitepapers/latest/database-caching-strategies-using-redis/caching-patterns.html", "Lazy loading (this pattern) compared with write-through."),
    source("Addressing Cascading Failures, in Site Reliability Engineering", "Google", "https://sre.google/sre-book/addressing-cascading-failures/", "What happens when the thing that protected you disappears. The whole book is free to read online."),
  ],
};
