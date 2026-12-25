import { BROWSER, e, erd, n, source, table } from "./shared.mjs";

export default {
  id: "modular-monolith",
  title: "Modular monolith",
  tagline: "Still one program, now with walls inside. Most apps can stop here.",
  idea: `It is still **one program and one database**. But inside, the code is cut by **topic** instead of only by layer: Catalog, Orders, Billing.

Each module has a **front door**: a few public functions. Everything behind the door is private, and that includes its **tables**. If Orders wants something from Catalog, it knocks. It never climbs in through the database window.

You get tidy borders without paying for a network between the parts.`,

  board: {
    nodes: [
      n("browser", "client", "Browser", [150, 0, 160, 60]),
      n("app", "boundary", "The shop (one program)", [0, 130, 460, 300]),
      n("web", "service", "Web layer", [150, 50, 160, 60], "", "app"),
      n("catalog", "service", "Catalog", [20, 190, 120, 80], "reserve()", "app"),
      n("orders", "service", "Orders", [170, 190, 120, 80], "placeOrder()", "app"),
      n("billing", "service", "Billing", [320, 190, 120, 80], "invoice()", "app"),
      n("server", "boundary", "", [0, 490, 460, 150]),
      n("db", "text", "One database, each table has one owner", [40, 105, 380, 40], "", "server"),
      n("t1", "database", "products", [20, 20, 120, 80], "", "server"),
      n("t2", "database", "orders", [170, 20, 120, 80], "", "server"),
      n("t3", "database", "invoices", [320, 20, 120, 80], "", "server"),
    ],
    edges: [
      e("request", "browser>web", "bt", "POST /orders"),
      e("place", "web>orders", "bt"),
      e("reserve", "orders>catalog", "lr"),
      e("invoice", "orders>billing", "rl"),
      e("own1", "catalog>t1", "bt"),
      e("own2", "orders>t2", "bt"),
      e("own3", "billing>t3", "bt"),
    ],
  },
  parts: {
    browser: BROWSER,
    web: "As before: HTTP in, HTTP out. It only knocks on the modules' front doors.",
    catalog: "Owns products, prices and stock. Its front door is `priceOf()` and `reserve()`. Inside, it can have its own small layers.",
    orders: "Owns orders. It leads this story and asks the other two for help.",
    billing: "Owns invoices. It knows nothing about stock.",
    t1: "Belongs to Catalog. Nobody else reads or writes it.",
    t2: "Belongs to Orders.",
    t3: "Belongs to Billing.",
    db: "One database server, so one backup and one transaction. But each table belongs to exactly one module, and only that module may read or write it.",
  },

  walks: [
    {
      title: "An order crosses three modules",
      steps: [
        { at: ["browser", "request", "web", "place", "orders"], text: "The web layer calls `orders.placeOrder()`." },
        { at: ["orders", "reserve", "catalog"], text: "Orders needs stock. It asks at Catalog's front door: `catalog.reserve(items)`. This is an ordinary function call, so there is no network to fail." },
        { at: ["catalog", "own1", "t1"], text: "Catalog updates **its own** table. Orders has no idea what that table looks like." },
        { at: ["orders", "own2", "t2"], text: "Orders writes the order in **its own** table." },
        { at: ["orders", "invoice", "billing", "own3", "t3"], text: "Orders calls `billing.invoice(order)`, and Billing writes the invoice." },
        { at: ["db", "t1", "t2", "t3"], text: "All three writes are in one database, so one transaction can cover them. All or nothing, for free. Remember this moment: with microservices you lose it." },
      ],
    },
    {
      title: "Somebody takes a shortcut",
      trouble: true,
      steps: [
        { at: ["orders", "t1"], text: "A report needs product names. Somebody joins the `products` table straight from the Orders code. It works, and it ships." },
        { at: ["catalog", "own1", "t1"], text: "Months later Catalog renames the column `name` to `title`. It is Catalog's own table, and all of Catalog's tests pass." },
        { at: ["orders"], text: "Orders breaks, in a report nobody connected with Catalog. The wall was a drawing, not a wall." },
        { at: ["orders", "reserve", "catalog"], text: "The fix: Orders asks `catalog.namesOf(ids)`. Now Catalog can change its table and keep its promise." },
        { at: ["app"], text: "And make the wall real: a check in your tests that **fails the build** when a module imports another module's insides. A rule that nobody checks lasts about two weeks." },
      ],
    },
  ],

  flow: {
    title: "Where does this new code go?",
    nodes: [
      n("start", "actor", "New feature", [90, 0, 160, 50]),
      n("fits", "decision", "Fits a module's topic?", [80, 100, 180, 120]),
      n("in", "box", "Put it in that module", [320, 125, 140, 70]),
      n("own", "decision", "Has its own data and rules?", [80, 280, 180, 130]),
      n("new", "box", "Make a new module", [320, 310, 140, 70]),
      n("help", "box", "Small helper, next to the code that uses it", [90, 470, 160, 80]),
      n("other", "decision", "Needs another module's data?", [310, 460, 160, 130]),
      n("door", "box", "Call its front door. Never its tables.", [310, 650, 160, 80]),
    ],
    edges: [
      e("f1", "start>fits", "bt"), e("f2", "fits>in", "rl", "yes"), e("f3", "fits>own", "bt", "no"),
      e("f4", "own>new", "rl", "yes"), e("f5", "own>help", "bt", "no"),
      e("f7", "new>other", "bt"), e("f8", "other>door", "bt", "yes"),
    ],
  },

  code: {
    layout: `src/
  web/
  modules/
    catalog/
      index.js      the front door: the only file others import
      internal/     rules and SQL, private
    orders/
      index.js
      internal/
    billing/
      index.js
      internal/
tests/
  walls.test.js     fails when somebody climbs over`,
    title: "A front door, and a test that guards it",
    text: `// modules/catalog/index.js: everything others may use
export { priceOf, namesOf, reserve } from './internal/stock.js'

// modules/orders/internal/place.js
import * as catalog from '../../catalog/index.js'
import * as billing from '../../billing/index.js'

export const placeOrder = (customerId, items) =>
  db.transaction(async (tx) => {
    await catalog.reserve(tx, items)
    const order = await insertOrder(tx, customerId, items)
    await billing.invoice(tx, order)
    return order
  })

// tests/walls.test.js
for (const file of filesIn('src/modules')) {
  for (const target of importsOf(file)) {
    const climbs = target.includes('/internal/')
      && moduleOf(target) !== moduleOf(file)
    assert(!climbs, file + ' climbs into ' + target)
  }
}`,
  },

  erd: erd("Tables with owners", [
    table("products", [0, 0], ["id bigint pk", "name varchar(200)", "price_cents int", "stock int"], "Owner: Catalog"),
    table("orders", [290, 0], ["id bigint pk", "customer_id bigint", "status varchar(20)", "total_cents int"], "Owner: Orders"),
    table("order_lines", [0, 220], ["id bigint pk", "order_id bigint -> orders", "product_id bigint | An id only. No foreign key across the wall, so Catalog stays free to change.", "quantity int", "price_cents int"], "Owner: Orders"),
    table("invoices", [290, 220], ["id bigint pk", "order_id bigint | An id only, for the same reason.", "total_cents int", "paid_at datetime null"], "Owner: Billing"),
  ]),

  use: ["The layered app works, but every change touches everything.", "Two or more people work on different topics.", "You think you may need separate services one day. Good walls now make that split possible later."],
  avoid: ["The app is still small. Walls around three files are just furniture.", "You don't know the topics yet. Wrong walls cost more than no walls."],
  breaks: [
    { what: "The walls get holes.", fix: "One import here, one join there. Let the build check the walls from the first day." },
    { what: "Modules go in circles.", fix: "Orders calls Billing and Billing calls Orders. Now neither can change alone. Turn one direction into an event, see example 6, or merge the two." },
    { what: "The walls are in the wrong place.", fix: "If two modules always change together, they are one module. Inside one program, moving a wall is a normal refactor. Between services it is a project." },
  ],
  check: [
    { q: "Orders needs product names for a report. Why not just join the products table?", a: "Because then Catalog can't change its own table without breaking Orders. Ask Catalog for the names instead." },
    { q: "What do you still have here that microservices take away?", a: "One transaction across all modules, plain function calls that can't time out, and one thing to deploy." },
  ],
  sources: [
    source("Deconstructing the Monolith", "Shopify Engineering", "https://shopify.engineering/deconstructing-monolith-designing-software-maximizes-developer-productivity", "A very large shop that chose walls inside one program over microservices."),
    source("Under Deconstruction: The State of Shopify's Monolith", "Shopify Engineering", "https://shopify.engineering/shopify-monolith", "The honest follow-up: how hard good walls and cycle-free modules are."),
    source("Monolith First", "Martin Fowler", "https://www.martinfowler.com/bliki/MonolithFirst.html", "Why it is easier to find the right borders inside one program."),
    source("Presentation Domain Data Layering", "Martin Fowler", "https://www.martinfowler.com/bliki/PresentationDomainDataLayering.html", "Cut the top level by topic, and keep layers inside each topic."),
  ],
};
