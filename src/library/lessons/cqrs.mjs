import { BROWSER, e, erd, n, source, table } from "./shared.mjs";

export default {
  id: "cqrs",
  title: "CQRS",
  tagline: "One model for changing things, another for looking at them.",
  idea: `CQRS stands for *Command Query Responsibility Segregation*. Big words for a small idea: **the code that changes data and the code that shows data don't have to share a model.**

Changing an order needs rules: is it paid, may it still be cancelled? Showing the order list needs none of that. It needs one flat row per order, fast.

So you make two sides. **Commands** go to the write side, with its careful tables. **Queries** go to the read side, with tables shaped like the screen. It comes in levels, and the first level costs almost nothing. This board shows the last one.`,

  board: {
    nodes: [
      n("browser", "client", "Browser", [150, 0, 160, 60]),
      n("commands", "service", "Commands", [0, 150, 180, 80], "rules and changes"),
      n("queries", "service", "Queries", [280, 150, 180, 80], "no rules, just rows"),
      n("write", "database", "Write tables", [0, 320, 180, 90], "the truth"),
      n("read", "database", "Read tables", [280, 320, 180, 90], "shaped like the screen"),
      n("projector", "service", "Projector", [140, 500, 180, 70], "keeps the read side fresh"),
    ],
    edges: [
      e("change", "browser>commands", "lt", "change"),
      e("look", "browser>queries", "rt", "look"),
      e("store", "commands>write", "bt"),
      e("fetch", "queries>read", "bt"),
      e("events", "write>projector", "bl", "events"),
      e("update", "projector>read", "rb", "update"),
    ],
  },
  parts: {
    browser: BROWSER,
    commands: "Takes wishes like “cancel order 42”, checks the rules, and changes the write tables. It answers yes or no, not with a page full of data.",
    queries: "Reads one table and returns it. There is hardly any code here, and that is the point.",
    write: "Tidy tables, each fact stored once. This is the truth.",
    read: "Flat tables, one per screen, with facts repeated wherever that saves a join. You can throw them away and build them again.",
    projector: "Listens to changes on the write side and updates the read tables. It is a listener as in example 6, so the same event twice must do no harm.",
  },

  walks: [
    {
      title: "Cancel an order, then look at the list",
      steps: [
        { at: ["browser", "change", "commands"], text: "The customer presses “Cancel”. That is a **command**: `CancelOrder 42`." },
        { at: ["commands", "store", "write"], text: "The write side checks the rule: not shipped yet? Then it changes the order and saves an event, in one transaction." },
        { at: ["write", "events", "projector"], text: "The projector gets the event `OrderCancelled`." },
        { at: ["projector", "update", "read"], text: "It changes one row in the read table: status is now “cancelled”." },
        { at: ["browser", "look", "queries", "fetch", "read"], text: "The list page runs `SELECT * FROM order_list WHERE customer_id = 7`. No joins, no adding up. That is as fast as it gets." },
      ],
    },
    {
      title: "The list is a second behind",
      trouble: true,
      steps: [
        { at: ["browser", "change", "commands", "store", "write"], text: "The customer cancels, and the write side says yes." },
        { at: ["browser", "look", "queries", "fetch", "read"], text: "The page reloads at once. The projector hasn't caught up. The list still says “paid”." },
        { at: ["browser", "change", "commands"], text: "So the customer presses “Cancel” again. The write side must handle that calmly: already cancelled, fine." },
        { at: ["browser"], text: "Fix one: show the new status on the page right away, since you know the command worked." },
        { at: ["write", "read"], text: "Fix two: don't have a gap. If both tables are in **one database**, update both in the same transaction. Then there is no projector and no delay. Try this level first." },
      ],
    },
    {
      title: "The read table is wrong",
      trouble: true,
      steps: [
        { at: ["projector", "update", "read"], text: "The projector had a bug, and for a week it counted the items wrong." },
        { at: ["write"], text: "Nothing is lost. The truth is on the write side, and that side is right." },
        { at: ["projector"], text: "Fix the bug, and build a **new** read table from the write tables, next to the old one." },
        { at: ["queries", "fetch", "read"], text: "When it has caught up, point the queries at the new table and drop the old one. The customers notice nothing." },
        { at: ["projector", "read"], text: "Write and test that rebuild **before** you need it. If you can't rebuild the read side, it has secretly become a second truth." },
      ],
    },
  ],

  flow: {
    title: "How far should you go?",
    nodes: [
      n("start", "actor", "“The list page is slow”", [80, 0, 180, 60]),
      n("index", "decision", "Tried an index and a better query?", [60, 110, 220, 140]),
      n("do", "box", "Do that. You are probably done.", [320, 140, 140, 80]),
      n("same", "decision", "Is a separate read query on the same tables enough?", [60, 300, 220, 160]),
      n("l1", "box", "Level 1: two sets of code, same tables", [320, 335, 140, 90]),
      n("late", "decision", "Same database, and may writes get a bit slower?", [60, 510, 220, 160]),
      n("l2", "box", "Level 2: a read table, updated in the same transaction", [320, 540, 140, 100]),
      n("l3", "box", "Level 3: own read store, updated by events. The board above.", [70, 720, 200, 90]),
    ],
    edges: [
      e("f1", "start>index", "bt"), e("f2", "index>do", "rl", "no"), e("f3", "index>same", "bt", "yes"), e("f4", "same>l1", "rl", "yes"),
      e("f5", "same>late", "bt", "no"), e("f6", "late>l2", "rl", "yes"), e("f7", "late>l3", "bt", "no"),
    ],
  },

  code: {
    title: "Two sides, and the projector between them",
    text: `// Write side: rules, one transaction
export const cancelOrder = (orderId, customerId) =>
  db.transaction(async (tx) => {
    const order = await loadForUpdate(tx, orderId)
    if (order.customerId !== customerId) throw new NotFound()
    if (order.status === 'cancelled') return       // pressed twice, fine
    if (order.status === 'shipped') throw new TooLate()
    await setStatus(tx, orderId, 'cancelled')
    await addToOutbox(tx, 'OrderCancelled', { orderId })
  })

// Read side: no rules
export const orderList = (customerId) =>
  readDb.all('SELECT * FROM order_list WHERE customer_id = ?', [customerId])

// Projector: setting a value twice gives the same result.
// No row changed? Then OrderPlaced hasn't arrived yet: try again later.
on('OrderCancelled', ({ orderId }) =>
  readDb.run('UPDATE order_list SET status = ? WHERE order_id = ?',
    ['cancelled', orderId]))`,
  },

  erd: erd("Write tables and read table", [
    table("orders", [0, 0], ["id bigint pk", "customer_id bigint", "status varchar(20)", "created_at datetime"], "Write side"),
    table("order_lines", [290, 0], ["id bigint pk", "order_id bigint -> orders", "product_id bigint", "quantity int", "price_cents int"], "Write side"),
    table("order_list", [0, 230], ["order_id bigint pk", "customer_id bigint", "customer_name varchar(100) | Copied, so the list needs no join.", "item_count int | Added up once, when the order changes, and not on every view.", "total_cents int", "status varchar(20)", "updated_at datetime"], "Read side: one row per line on screen"),
  ]),

  use: ["The rules for changing data are complicated, and the screens need the data in a very different shape.", "Reads outnumber writes by far, and indexes and a cache are not enough any more.", "Use it for **one part** of the app, such as orders. Never for everything."],
  avoid: ["Your screens mostly show and edit the same record. That is most apps, and plain tables are better.", "You only want a faster report. A read-only copy of the database gives you that.", "A list that is a second behind would confuse people, and both sides can't share a database."],
  breaks: [
    { what: "Twice the code for no gain.", fix: "Each new field now goes through a command, an event, the projector and a read table. If the two sides look the same, go back to one model." },
    { what: "The projector stops, silently.", fix: "The pages still load, with old data. Measure how far behind the read side is, and raise an alarm." },
    { what: "It gets mixed up with event sourcing.", fix: "Event sourcing means that the events themselves *are* the stored truth. That is another pattern with its own costs. CQRS works fine without it, as it does here." },
  ],
  check: [
    { q: "Which side may refuse to cancel an order?", a: "Only the write side. The read side can hide the button to be kind, but it may be out of date, so it never decides." },
    { q: "What is the cheapest form of CQRS?", a: "Level 1: separate functions for reading and for changing, on the same tables. No events, no delay." },
  ],
  sources: [
    source("CQRS", "Martin Fowler", "https://www.martinfowler.com/bliki/CQRS.html", "A clear explanation with a loud warning: for most systems it adds risky complexity."),
    source("CQRS pattern", "Microsoft, Azure Architecture Center", "https://learn.microsoft.com/azure/architecture/patterns/cqrs", "One store or two, and what each needs."),
    source("Exploring CQRS and Event Sourcing", "Microsoft patterns & practices", "https://www.microsoft.com/download/details.aspx?id=34774", "Free e-book: a team builds a real system this way and writes down what went wrong. Old, and still honest.", "pdf"),
    source("Designing Data-Intensive Applications, 2nd edition", "Martin Kleppmann and Chris Riccomini, O'Reilly", "https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/", "The bigger idea behind it: data you store, and data you derive from it.", "book"),
  ],
};
