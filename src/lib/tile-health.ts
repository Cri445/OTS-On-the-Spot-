/*
 * Keeps count of how the real map tiles are doing, and says when to give up
 * on them and when a view of them is whole again. The map itself (see
 * base-layer.ts) acts on it; the counting is kept apart so that the tests can
 * try the rule without a browser.
 *
 * The rule has to be right in both directions:
 *
 * - One tile that fails is a hiccup. The real map stays.
 * - A tile that is asked for and never answered is a tile that failed, and
 *   one of those alone is a hiccup too. Swapping a whole map of real tiles
 *   for the offline one because a single request went astray would be a loss.
 * - Several that fail in a row, with none arriving in between, are a tile
 *   server that cannot be reached: two before any tile has arrived, when there
 *   is no map on screen to lose yet, and three after that.
 * - A browser that still has some tiles from an earlier visit can mix arrivals
 *   and failures so that no three failures ever come in a row. So when all the
 *   tiles of a move have been answered, the real map is also given up if at
 *   least two of them failed and no more arrived than failed.
 * - The real map comes back when a whole view of its tiles has arrived, not
 *   one missing. Anything less would swap a complete map for one with holes.
 */

/** Tiles failing in a row, with none arriving in between, that mean the tile server is out of reach. */
const IN_A_ROW = 3;
/** The same before any tile has arrived at all. */
const IN_A_ROW_AT_THE_START = 2;

export class TileHealth {
  private everLoaded = false;
  private failedInARow = 0;
  /** What has become of the tiles asked for since the view last settled. */
  private loaded = 0;
  private failed = 0;

  /** A tile has arrived. */
  tileLoaded(): void {
    this.everLoaded = true;
    this.failedInARow = 0;
    this.loaded++;
  }

  /** A tile has failed. Answers whether that is one too many in a row. */
  tileFailed(): boolean {
    this.failed++;
    this.failedInARow++;
    return this.failedInARow >= (this.everLoaded ? IN_A_ROW : IN_A_ROW_AT_THE_START);
  }

  /**
   * So many tiles were asked for and nothing has been heard of them for too
   * long. Each counts as one that failed. Answers whether that is too many in
   * a row.
   */
  tilesSilent(count: number): boolean {
    let tooMany = false;
    for (let i = 0; i < count; i++) tooMany = this.tileFailed() || tooMany;
    return tooMany;
  }

  /**
   * Every tile asked for has arrived or failed. Answers how that went, and
   * starts counting afresh for the next move: "whole" with none missing,
   * "lost" with too many missing to keep the real map, "patchy" in between.
   */
  settled(): 'whole' | 'patchy' | 'lost' {
    const { loaded, failed } = this;
    this.loaded = this.failed = 0;
    if (failed >= 2 && failed >= loaded) return 'lost';
    return loaded > 0 && failed === 0 ? 'whole' : 'patchy';
  }
}
