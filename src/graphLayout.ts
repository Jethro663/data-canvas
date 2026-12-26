/**
 * Automatic layout for the workspace graph view.
 *
 * A small force-directed layout (Fruchterman-Reingold): every pair of items
 * pushes apart, every link pulls its two ends together, and a weak pull to the
 * centre keeps separate clusters on screen. It is deterministic (same graph,
 * same picture) because items start on a circle in path order, not at random
 * spots, so the view does not jump around between reloads.
 *
 * Cards are four times wider than tall, so the finished picture is pressed
 * flatter (FLAT) and cards that then overlap are pushed apart. That fits about
 * twice as many readable cards in a window.
 *
 * Items with no links at all are left out of the simulation and lined up in a
 * grid under the graph, so they are easy to spot and do not crowd it.
 *
 * Settings someone may change:
 *   NODE_W / NODE_H  the size the view draws an item card at (keep in step with .gnode in index.css).
 *   SPACING          the preferred distance between linked items, in pixels.
 *   FLAT             how much of its height the picture keeps, 0 to 1.
 *   GAP_X / GAP_Y    the least empty space between two cards, in pixels.
 *   FEW              up to this many linked items there is space to spare: they are
 *                    not pressed flat and stand FEW_SPACING apart, so the names
 *                    on the arrows stay readable.
 *   ITERATIONS       more steps give a calmer layout but cost time; the cost
 *                    grows with the square of the item count, so there are
 *                    fewer in larger workspaces.
 *   MANY             above this many linked items even that takes too long. They
 *                    then go on a spiral around the most linked item, near the
 *                    items they are linked to.
 */

export const NODE_W = 190
export const NODE_H = 48
const SPACING = 145
const FLAT = 0.6
const FEW = 25
const FEW_SPACING = 200
const GAP_X = 24
const GAP_Y = 20
const ITERATIONS = 320
export const MANY = 1000

export interface XY { x: number; y: number }

/**
 * @param keys      node keys in a stable order
 * @param edges     links as [fromKey, toKey] pairs (direction does not matter for layout)
 * @param previous  positions to keep for items that already have one (for example after a
 *                  live refresh), so only new items move into place
 * @returns top-left corner of each item card
 */
export function layoutGraph(keys: string[], edges: [string, string][], previous: Map<string, XY> = new Map()): Map<string, XY> {
  const linked = new Set<string>()
  const pairs: [number, number][] = []
  const index = new Map<string, number>()
  for (const [a, b] of edges) { if (a !== b) { linked.add(a); linked.add(b) } }
  const active = keys.filter((k) => linked.has(k))
  active.forEach((k, i) => index.set(k, i))
  for (const [a, b] of edges) { const i = index.get(a), j = index.get(b); if (i !== undefined && j !== undefined && i !== j) pairs.push([i, j]) }

  const n = active.length
  const flat = n > FEW && n <= MANY ? FLAT : 1 // above MANY the spiral is already wide
  const pos: XY[] = active.map((k, i) => {
    const p = previous.get(k)
    if (p) return { x: p.x + NODE_W / 2, y: (p.y + NODE_H / 2) / flat }
    const angle = (2 * Math.PI * i) / Math.max(1, n)
    const r = (n > FEW ? SPACING : FEW_SPACING) * Math.max(1, Math.sqrt(n) * 0.8)
    return { x: Math.cos(angle) * r, y: Math.sin(angle) * r }
  })
  const pinned = active.map((k) => previous.has(k))
  const allPinned = n > 0 && pinned.every(Boolean)

  if (n > MANY && !allPinned) {
    const next: number[][] = active.map(() => [])
    for (const [i, j] of pairs) { next[i].push(j); next[j].push(i) }
    const placed = new Set<number>()
    for (const start of [...next.keys()].sort((a, b) => next[b].length - next[a].length)) {
      if (placed.has(start)) continue
      placed.add(start)
      const queue = [start]
      for (const i of queue) for (const j of next[i]) if (!placed.has(j)) { placed.add(j); queue.push(j) }
    }
    // A sunflower: each item one golden angle further, so the spiral is filled evenly. Cards are wide, so stretch it.
    let turn = 0
    for (const i of placed) {
      const r = 85 * Math.sqrt(turn), angle = turn++ * 2.399963
      if (!pinned[i]) pos[i] = { x: Math.cos(angle) * r * 1.6, y: Math.sin(angle) * r }
    }
  } else if (n > 1 && !allPinned) {
    const k = n > FEW ? SPACING : FEW_SPACING
    const steps = Math.max(60, Math.min(ITERATIONS, Math.floor(4_000_000 / (n * n))))
    let temp = k * 2
    const cool = temp / steps
    const disp: XY[] = pos.map(() => ({ x: 0, y: 0 }))
    for (let s = 0; s < steps; s++) {
      for (const d of disp) { d.x = 0; d.y = 0 }
      for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
          let dx = pos[i].x - pos[j].x, dy = pos[i].y - pos[j].y
          // Cards are wider than tall, so measure horizontal distance a bit shorter.
          dx *= 0.75
          let dist = Math.hypot(dx, dy)
          if (dist < 1) { dx = (i - j) || 1; dy = 1; dist = Math.hypot(dx, dy) }
          const f = (k * k) / dist
          disp[i].x += (dx / dist) * f; disp[i].y += (dy / dist) * f
          disp[j].x -= (dx / dist) * f; disp[j].y -= (dy / dist) * f
        }
      }
      for (const [i, j] of pairs) {
        const dx = pos[i].x - pos[j].x, dy = pos[i].y - pos[j].y
        const dist = Math.max(1, Math.hypot(dx, dy))
        const f = (dist * dist) / k
        disp[i].x -= (dx / dist) * f; disp[i].y -= (dy / dist) * f
        disp[j].x += (dx / dist) * f; disp[j].y += (dy / dist) * f
      }
      for (let i = 0; i < n; i++) {
        if (pinned[i]) continue
        disp[i].x -= pos[i].x * 0.02; disp[i].y -= pos[i].y * 0.02
        const len = Math.max(1, Math.hypot(disp[i].x, disp[i].y))
        const step = Math.min(len, temp)
        pos[i].x += (disp[i].x / len) * step
        pos[i].y += (disp[i].y / len) * step
      }
      temp = Math.max(2, temp - cool)
    }
  }
  for (const p of pos) p.y *= flat
  if (n > FEW && n <= MANY && !allPinned) separate(pos, pinned)

  const out = new Map<string, XY>()
  let maxY = -Infinity, minX = Infinity
  active.forEach((key, i) => {
    const p = { x: Math.round(pos[i].x - NODE_W / 2), y: Math.round(pos[i].y - NODE_H / 2) }
    out.set(key, p)
    maxY = Math.max(maxY, p.y); minX = Math.min(minX, p.x)
  })

  // Unlinked items: a grid below the graph (or at the origin when nothing is linked).
  const loose = keys.filter((key) => !linked.has(key))
  const cols = Math.max(3, Math.ceil(Math.sqrt(loose.length * 2)))
  const top = Number.isFinite(maxY) ? maxY + NODE_H + 90 : 0
  const left = Number.isFinite(minX) ? minX : 0
  loose.forEach((key, i) => {
    out.set(key, previous.get(key) ?? { x: left + (i % cols) * (NODE_W + GAP_X), y: top + Math.floor(i / cols) * (NODE_H + GAP_Y) })
  })
  return out
}

/** Push cards that overlap apart, the shorter way out. Cards that already had a place stay there. */
function separate(pos: XY[], pinned: boolean[]) {
  // Too many cards for the space they take: spread them all first, or pushing pairs apart never ends.
  const xs = pos.map((p) => p.x), ys = pos.map((p) => p.y)
  const room = (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys))
  const grow = Math.sqrt((pos.length * (NODE_W + GAP_X) * (NODE_H + GAP_Y) * 2.2) / Math.max(1, room))
  if (grow > 1 && !pinned.some(Boolean)) for (const p of pos) { p.x *= grow; p.y *= grow }
  for (let pass = 0; pass < 80; pass++) {
    let moved = false
    for (let i = 0; i < pos.length; i++) {
      for (let j = i + 1; j < pos.length; j++) {
        if (pinned[i] && pinned[j]) continue
        const dx = pos[j].x - pos[i].x, dy = pos[j].y - pos[i].y
        const overX = NODE_W + GAP_X - Math.abs(dx), overY = NODE_H + GAP_Y - Math.abs(dy)
        if (overX <= 0.5 || overY <= 0.5) continue
        moved = true
        const axis = overX < overY ? 'x' : 'y'
        const push = axis === 'x' ? (dx < 0 ? -overX : overX) : (dy < 0 ? -overY : overY)
        const share = pinned[i] ? 0 : pinned[j] ? 1 : 0.5
        pos[i][axis] -= push * share
        pos[j][axis] += push * (1 - share)
      }
    }
    if (!moved) return
  }
}
