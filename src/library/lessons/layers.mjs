import { e, erd, n, source, table } from "./shared.mjs";

export default {
  id: "layers",
  title: "Monolith with layers",
  tagline: "One program, one database, three layers. Start here.",
  idea: `The whole shop is **one program** that you deploy in one piece. Inside it, the code is sorted into three layers, and each layer has one kind of job:

- **Web** speaks HTTP: routes, forms, JSON.
- **Business** knows the rules of the shop: prices, stock, who may buy.
- **Data** speaks SQL.

Calls go **down only**. The business layer never sees a web request, and the web layer never sees SQL. So you can change one without reading the others.`,

  board: {
    nodes: [
      n("browser", "client", "Browser", [150, 0, 160, 60]),
      n("app", "boundary", "The shop (one program)", [0, 130, 460, 400]),
      n("web", "service", "Web layer", [130, 50, 200, 70], "routes, input checks", "app"),
      n("business", "service", "Business layer", [130, 180, 200, 70], "the rules of the shop", "app"),
      n("data", "service", "Data layer", [130, 310, 200, 70], "SQL and transactions", "app"),
      n("db", "database", "Database", [150, 600, 160, 80]),
    ],
    edges: [
      e("order", "browser>web", "bt", "POST /orders"),
      e("place", "web>business", "bt", "placeOrder()"),
      e("save", "business>data", "bt", "save()"),
      e("sql", "data>db", "bt", "SQL"),
    ],
  },
  parts: {
    browser: "Shows the shop. It is outside your control, so nothing it sends can be trusted, prices least of all.",
    web: "Turns an HTTP request into a plain function call, and the result back into a reply. It checks the *shape* of the input: is there a cart, is the amount a number? It holds no shop rules.",
    business: "The heart. It decides: is this in stock, what does it cost, may this customer buy it? It has no idea whether it was called from a web page, a script or a test. That is why it is easy to test.",
    data: "The only place with SQL. It loads and saves orders, and runs the transaction.",
    db: "Keeps the data, and guards it with keys, constraints and transactions.",
  },

  walks: [
    {
      title: "A customer places an order",
      steps: [
        { at: ["browser", "order", "web"], text: "The browser sends the cart to `POST /orders`." },
        { at: ["web"], text: "The web layer checks the shape. An empty cart gets a **400** right here and goes no further." },
        { at: ["web", "place", "business"], text: "It calls a plain function: `placeOrder(customerId, items)`. From here on there is no HTTP." },
        { at: ["business", "save", "data"], text: "The business layer looks up the real prices and adds them up. It ignores any price the browser sent." },
        { at: ["data", "sql", "db"], text: "The data layer takes the stock and writes the order in **one transaction**. Either both happen or neither does." },
        { at: ["web", "order", "browser"], text: "The result travels back up. The web layer turns it into a **201** reply with the order number." },
      ],
    },
    {
      title: "Two people buy the last one",
      trouble: true,
      steps: [
        { at: ["browser", "order", "web", "place", "business"], text: "Two customers order the last mug in the same second. Both requests look at the stock and both see **1 left**." },
        { at: ["data", "sql", "db"], text: "The data layer does not trust that look. It runs `UPDATE products SET stock = stock - 1 WHERE id = 7 AND stock >= 1`." },
        { at: ["db"], text: "The database runs the two updates one after the other. The first changes 1 row. The second changes **0 rows**, because the stock is now 0." },
        { at: ["data", "save", "business"], text: "Zero rows means too late. The transaction is rolled back, so no half order is left behind." },
        { at: ["web", "order", "browser"], text: "The second customer gets a **409** and reads “Sold out”. Checking first is polite. The check inside the `UPDATE` is what keeps you safe." },
      ],
    },
  ],

  flow: {
    title: "What happens to an order",
    nodes: [
      n("start", "actor", "Order arrives", [90, 0, 160, 50]),
      n("shape", "decision", "Input valid?", [90, 100, 160, 110]),
      n("bad", "box", "400: fix your input", [320, 125, 140, 60]),
      n("price", "box", "Look up prices, add them up", [90, 260, 160, 70]),
      n("stock", "decision", "Enough stock?", [90, 380, 160, 110]),
      n("sold", "box", "Roll back. 409: sold out", [320, 400, 140, 70]),
      n("write", "box", "Write the order, commit", [90, 540, 160, 70]),
      n("done", "actor", "201: thank you", [90, 660, 160, 50]),
    ],
    edges: [
      e("f1", "start>shape", "bt"), e("f2", "shape>bad", "rl", "no"), e("f3", "shape>price", "bt", "yes"),
      e("f4", "price>stock", "bt"), e("f5", "stock>sold", "rl", "no"), e("f6", "stock>write", "bt", "yes"), e("f7", "write>done", "bt"),
    ],
  },

  code: {
    layout: `src/
  web/        routes, input checks, replies
  business/   orders, prices, stock: plain functions
  data/       SQL, one file per topic
  main        starts the app and connects the layers`,
    title: "The three layers in one request",
    text: `// web/orders.js
app.post('/orders', async (req, res) => {
  const items = readItems(req.body)          // wrong shape? 400
  const order = await placeOrder(req.user.id, items)
  res.status(201).json({ id: order.id })
})

// business/orders.js
export async function placeOrder(customerId, items) {
  const prices = await data.pricesOf(items)  // never from the browser
  const total = sum(items, prices)
  return data.saveOrder({ customerId, items, prices, total })
}

// data/orders.js
export function saveOrder(order) {
  return db.transaction(async (tx) => {
    for (const { productId, qty } of order.items) {
      const rows = await tx.run(
        'UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?',
        [qty, productId, qty])
      if (rows === 0) throw new SoldOut(productId)  // rolls back
    }
    return insertOrder(tx, order)
  })
}`,
  },

  erd: erd("Shop tables", [
    table("customers", [320, 240], ["id bigint pk", "email varchar(255) unique", "name varchar(100)"]),
    table("orders", [0, 0], ["id bigint pk", "customer_id bigint -> customers", "status varchar(20)", "total_cents int", "created_at datetime"]),
    table("products", [0, 240], ["id bigint pk", "name varchar(200)", "price_cents int", "stock int"]),
    table("order_lines", [300, 30], ["id bigint pk", "order_id bigint -> orders", "product_id bigint -> products", "quantity int", "price_cents int | The price on the day of the order. Later price changes must not touch it."]),
  ]),

  use: ["You are starting something new. This is the right default.", "One team, or just you.", "You don't yet know which parts will grow."],
  avoid: ["Several teams keep breaking each other's work in the same code.", "One part needs very different machines from the rest, such as video processing."],
  breaks: [
    { what: "The layers get fat.", fix: "The business layer turns into one big pile where everything calls everything. Cut it by topic: orders, catalog, billing. That is the next example." },
    { what: "Rules leak.", fix: "A price rule ends up in a route, then a second one in the SQL. Keep asking: could I test this rule without a web server?" },
    { what: "The database gets busy.", fix: "Usually before the program does. Look for a missing index first. A bigger machine comes second and a cache third." },
  ],
  check: [
    { q: "You add a phone app next to the website. Which layers change?", a: "Only the web layer: it gets new routes or replies. The rules and the SQL stay as they are." },
    { q: "Are three layers the same as three servers?", a: "No. Layers sort code. Servers, often called *tiers*, are machines. All three layers here run in one program." },
  ],
  sources: [
    source("Presentation Domain Data Layering", "Martin Fowler", "https://www.martinfowler.com/bliki/PresentationDomainDataLayering.html", "Why these three layers, and why to cut by topic once they grow."),
    source("Monolith First", "Martin Fowler", "https://www.martinfowler.com/bliki/MonolithFirst.html", "Why to begin with one program. He calls the advice tentative."),
    source("N-tier architecture style", "Microsoft, Azure Architecture Center", "https://learn.microsoft.com/en-us/azure/architecture/guide/architecture-styles/n-tier", "Layers compared with tiers, and what each costs."),
    source("Architect Modern Web Applications with ASP.NET Core and Azure", "Microsoft", "https://dotnet.microsoft.com/en-us/download/e-book/aspnet/pdf", "Free e-book on well-built single-program web apps. The examples are .NET, the ideas are not.", "pdf"),
  ],
};
