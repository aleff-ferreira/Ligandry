// The grid AutoGrid builds for a box, as the page says it before the server has answered. The rule is the server's, written once
// here: ligandry/prep/grid.py GridSpec.from_box, the call the box check (ligandry/pocket.py grid_for) and the preparation stage both
// make. A page that rounds the edge over the spacing instead says a number the grid does not have (31 A at 0.375 A: 84 points
// said, 85 built), and an odd interval count that AutoGrid would never be given.

/**
 * The AutoGrid intervals along an edge of `edge` angstrom at `spacing` angstrom (greater than zero): the edge in spacings, up
 * to the next even number (AutoGrid wants even counts), and at least two.
 */
export function gridIntervals(edge: number, spacing: number): number {
  return Math.max(2, 2 * Math.ceil(edge / spacing / 2));
}

/** The points a map holds along that edge: one more than it has intervals. */
export function gridPoints(edge: number, spacing: number): number {
  return gridIntervals(edge, spacing) + 1;
}
