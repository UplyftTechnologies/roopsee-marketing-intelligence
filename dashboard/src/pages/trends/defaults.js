/** What the Ad trends tab shows before anyone chooses: the main chart, the extra charts under it, and the headline tiles.
 *  Results are read from your own tracking (Meta's purchase counts follow its attribution window; Meta's own numbers stay one click away).
 *  The order follows the money: what is spent and what it returns, then the quality of the traffic, then the quiz. Pure (trends.test.js). */
export const DEFAULT_MAIN = 'own_roas'

/** The headline tiles: [measure, label]. */
export const DEFAULT_TILES = [['spend', 'Spend'], ['orders', 'Your orders'], ['cp_order', 'Cost per order'], ['own_roas', 'Return on spend (yours)'], ['ctr', 'Click rate']]

/** The extra charts. `single` = one ad, or ads drawn on their own: then frequency (is the ad wearing out?) takes the place of cost per visit. */
export const defaultExtras = (single) => ['cp_order', 'spend', 'ctr', single ? 'frequency' : 'cp_visit', 'cp_quiz']

/** The extra charts to draw: what the person saved (a list, even an empty one), else the defaults. */
export const extrasToShow = (saved, single) => (Array.isArray(saved) ? saved : defaultExtras(single))
