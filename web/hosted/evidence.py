"""What a finished match can show about itself, for the demo page.

Nothing here changes or scores a match. It reruns each method's own steps to
read out the decisions behind the route (`decisions`), places every GPS fix
along a route (`placement`), and lists where a route differs from the true
one (`mistakes`), in the same metres as `benchmark.metrics`.
"""

from dataclasses import dataclass

import numpy as np

from benchmark.metrics import road_count
from dataset import RoadGraph, Route, Track

SHOWN: int = 6  # OWN CHOICE: at most this many of a point's candidates are sent


# ---- decisions -----------------------------------------------------------

@dataclass
class Choice:
    """One point where the method chose a road: the fix it belongs to, the
    point it matched (x, y), and its candidates as (arc, metres along it)."""
    fix: int
    x: float
    y: float
    arc: np.ndarray
    along: np.ndarray
    chosen: int


def decisions(model: str, graph: RoadGraph, track: Track, sigma: float,
              beta: float) -> list[dict]:
    """The points a method decided on, in drive order. Every method skips
    some fixes, so this is shorter than the track."""
    if model == "hmm":
        found: list[Choice] = hmm_choices(graph, track, sigma, beta)
    else:
        found = {"mcm": mcm_choices, "segment": segment_choices,
                 "mdp": mdp_choices, "learned": learned_choices}[model](graph, track)
    return [described(graph, choice) for choice in found]


def described(graph: RoadGraph, choice: Choice) -> dict:
    """A choice as the page gets it: [lon, lat] positions and metres. The
    chosen candidate comes first, then the nearest others."""
    a, b = graph.arc_from[choice.arc], graph.arc_to[choice.arc]
    u: np.ndarray = np.clip(choice.along / np.maximum(graph.arc_length[choice.arc], 1e-9), 0, 1)
    lon: np.ndarray = graph.node_lon[a] + u * (graph.node_lon[b] - graph.node_lon[a])
    lat: np.ndarray = graph.node_lat[a] + u * (graph.node_lat[b] - graph.node_lat[a])
    x: np.ndarray = graph.node_x[a] + u * (graph.node_x[b] - graph.node_x[a])
    y: np.ndarray = graph.node_y[a] + u * (graph.node_y[b] - graph.node_y[a])
    metres: np.ndarray = np.hypot(x - choice.x, y - choice.y)

    options: list[list[float]] = []
    seen: set[tuple[float, float]] = set()
    for j in [choice.chosen, *np.argsort(metres, kind="stable").tolist()]:
        spot: tuple[float, float] = (round(float(lon[j]), 6), round(float(lat[j]), 6))
        if spot not in seen and len(options) < SHOWN:
            seen.add(spot)
            options.append([*spot, round(float(metres[j]), 1)])
    return {"fix": choice.fix, "candidates": len(choice.arc), "options": options}


def on_arcs(graph: RoadGraph, arcs: np.ndarray, x: float, y: float) -> np.ndarray:
    """Metres along each arc to its closest point to (x, y)."""
    u, _ = projected(graph, arcs, np.array([x]), np.array([y]))
    return u[0] * graph.arc_length[arcs]


def hmm_choices(graph: RoadGraph, track: Track, sigma: float, beta: float) -> list[Choice]:
    from hmm.online import OnlineHMM

    found: list[Choice] = []

    class Recorder(OnlineHMM):
        """Reads the best path out of each trip's columns as it ends."""

        def end_trip(self) -> None:
            j: int = int(np.argmax(self.stack[-1].score))
            for column in reversed(self.stack):
                near = column.candidates
                found.append(Choice(column.fix, float(track.x[column.fix]),
                                    float(track.y[column.fix]), near.arc, near.along, j))
                j = int(column.back[j])
            super().end_trip()

    decoder = Recorder(graph, sigma, beta)
    decoder.push(list(zip(track.lon.tolist(), track.lat.tolist(), track.t.tolist())))
    decoder.finish()
    return sorted(found, key=lambda choice: choice.fix)


def mcm_choices(graph: RoadGraph, track: Track) -> list[Choice]:
    from mcm.hyperparameters import EPSILON, EPSILON_TOPO, GRID_CELL
    from mcm.routing import Predecessors
    from mcm.score_matrix import offline
    from mcm.similarity import ArcGrid, similarities

    near: list[dict[int, float]] = similarities(graph, track, ArcGrid(graph, GRID_CELL), EPSILON)
    found: list[Choice] = []
    for fix, arc in offline(near, Predecessors(graph, EPSILON_TOPO)):
        arcs: np.ndarray = np.array(list(near[fix]), dtype=np.int64)
        x, y = float(track.x[fix]), float(track.y[fix])
        found.append(Choice(fix, x, y, arcs, on_arcs(graph, arcs, x, y),
                            int(np.nonzero(arcs == arc)[0][0])))
    return found


def segment_choices(graph: RoadGraph, track: Track) -> list[Choice]:
    from segment.action_graph import ActionGraph
    from segment.candidates import ArcGrid, nearest_arcs
    from segment.hyperparameters import (CANDIDATES, FIRST_RADIUS, GENTLE_TURN, GRID_CELL,
                                         KEY_TOLERANCE, MAX_TRAJECTORY_COST, OMEGA,
                                         SHARP_TURN, SIGMA)
    from segment.match import between_keys
    from segment.simplify import key_points
    from segment.viterbi import decode

    keys: list[int] = key_points(track, KEY_TOLERANCE)
    grid: ArcGrid = ArcGrid(graph, GRID_CELL)
    near = [nearest_arcs(grid, float(track.x[key]), float(track.y[key]), CANDIDATES,
                         FIRST_RADIUS) for key in keys]
    trips = decode(near, between_keys(track, keys, grid), track.fix_count(),
                   ActionGraph(graph, OMEGA, GENTLE_TURN, SHARP_TURN), SIGMA,
                   MAX_TRAJECTORY_COST)
    found: list[Choice] = []
    for first, chosen in trips:
        for key, arc in enumerate(chosen, start=first):
            arcs, x, y = near[key][0], float(track.x[keys[key]]), float(track.y[keys[key]])
            found.append(Choice(keys[key], x, y, arcs, on_arcs(graph, arcs, x, y),
                                int(np.nonzero(arcs == arc)[0][0])))
    return found


def mdp_choices(graph: RoadGraph, track: Track) -> list[Choice]:
    from mdp.candidates import adopt, search
    from mdp.hyperparameters import (GRID_CELL, K_NEAREST, RADIUS, RADIUS_UPPER,
                                     SIMPLIFY_TOLERANCE)
    from mdp.match import cleaned_shape
    from mdp.network import ArcGrid, road_edges
    from mdp.routing import Router
    from mdp.value_iteration import solve

    grid: ArcGrid = ArcGrid(graph, GRID_CELL)
    shape = cleaned_shape(track, grid, SIMPLIFY_TOLERANCE)
    edges: np.ndarray = road_edges(graph)
    own = [search(grid, edges, float(x), float(y), K_NEAREST, RADIUS, RADIUS_UPPER)
           for x, y in zip(shape.x, shape.y)]
    sets = adopt(own, shape.x, shape.y, GRID_CELL)
    chosen: list[int] = solve(sets, shape, Router(graph)).chosen
    # The cleaning keeps no fix numbers, so its points are lined up again.
    fixes: np.ndarray = in_order((track.x[None, :] - shape.x[:, None]) ** 2
                                 + (track.y[None, :] - shape.y[:, None]) ** 2)
    return [Choice(int(fixes[j]), float(shape.x[j]), float(shape.y[j]),
                   sets[j].arc, sets[j].along, chosen[j]) for j in range(len(chosen))]


def learned_choices(graph: RoadGraph, track: Track) -> list[Choice]:
    from learned.evaluate import labelling
    from learned.lattice import Builder
    from learned.serving import PARAMETERS, WEIGHTS

    builder: Builder = Builder(graph)
    decided = builder.decision_track(track, PARAMETERS)
    lattice = builder.lattice(track, PARAMETERS, None)
    points = lattice.points
    chosen: np.ndarray = labelling(lattice, WEIGHTS).chosen
    return [Choice(int(decided.first_fix[j]), float(decided.x[j]), float(decided.y[j]),
                   points[j].arc, points[j].along, int(chosen[j]))
            for j in range(len(points))]


# ---- fixes along a route -------------------------------------------------

def projected(graph: RoadGraph, arcs: np.ndarray, x: np.ndarray,
              y: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """For every point (row) and arc (column): how far along the arc its
    closest position lies (0 to 1), and the squared distance to it."""
    ax, ay = graph.node_x[graph.arc_from[arcs]], graph.node_y[graph.arc_from[arcs]]
    dx = graph.node_x[graph.arc_to[arcs]] - ax
    dy = graph.node_y[graph.arc_to[arcs]] - ay
    px, py = x[:, None] - ax, y[:, None] - ay
    u: np.ndarray = np.clip((px * dx + py * dy) / np.maximum(dx * dx + dy * dy, 1e-12), 0, 1)
    return u, (px - u * dx) ** 2 + (py - u * dy) ** 2


def in_order(cost: np.ndarray) -> np.ndarray:
    """One column for every row, never moving left, with the least total."""
    rows, columns = cost.shape
    total: np.ndarray = cost[0].copy()
    came: np.ndarray = np.zeros((rows, columns), dtype=np.int64)
    for i in range(1, rows):
        least: np.ndarray = np.minimum.accumulate(total)
        fresh: np.ndarray = np.concatenate([[True], total[1:] < least[:-1]])
        came[i] = np.maximum.accumulate(np.where(fresh, np.arange(columns), 0))
        total = least + cost[i]
    column: int = int(np.argmin(total))
    out: np.ndarray = np.zeros(rows, dtype=np.int64)
    for i in range(rows - 1, -1, -1):
        out[i] = column
        column = int(came[i][column])
    return out


def placement(graph: RoadGraph, route: Route, track: Track) -> np.ndarray:
    """Where on the route the vehicle is at every fix, as arc number + share
    of that arc driven. It never goes back, and lies as near the fixes as
    that allows."""
    if len(route.arcs) == 0:
        return np.zeros(0)
    u, squared = projected(graph, route.arcs, track.x, track.y)
    arcs: np.ndarray = in_order(squared)
    return np.maximum.accumulate(arcs + u[np.arange(len(arcs)), arcs])


# ---- mistakes ------------------------------------------------------------

@dataclass
class Stretch:
    """Neighbouring arcs of a route that the other route does not drive."""
    wrong: bool   # driven but not true; else true but not driven
    start: int    # number of its first arc in its route
    arcs: np.ndarray
    first: int    # the fixes on either side of it
    last: int


def mistakes(graph: RoadGraph, route: Route, truth: Route, on_route: np.ndarray,
             on_truth: np.ndarray) -> list[tuple[int, int, list[Stretch]]]:
    """Every place the route is wrong: its first and last fix, and the wrong
    and missed stretches there. All stretches together are exactly the
    `added` and `missed` metres of `score_route`."""
    found: list[Stretch] = (stretches(graph, route, truth, on_route, True)
                            + stretches(graph, truth, route, on_truth, False))
    found.sort(key=lambda s: (s.first, s.last))
    places: list[tuple[int, int, list[Stretch]]] = []
    for stretch in found:
        if places and stretch.first <= places[-1][1]:
            first, last, parts = places[-1]
            places[-1] = (first, max(last, stretch.last), [*parts, stretch])
        else:
            places.append((stretch.first, stretch.last, [stretch]))
    return places


def stretches(graph: RoadGraph, route: Route, other: Route, on_route: np.ndarray,
              wrong: bool) -> list[Stretch]:
    """The runs of arcs driven more often in `route` than in `other`; of a
    road driven too often, the last drives count as the extra ones."""
    left: np.ndarray = road_count(graph, other)
    extra: list[int] = []
    for i, road in enumerate(graph.canonical_arc[route.arcs].tolist()):
        left[road] -= 1
        if left[road] < 0:
            extra.append(i)
    runs = np.split(np.array(extra, dtype=np.int64),
                    np.nonzero(np.diff(extra) != 1)[0] + 1) if extra else []
    end: int = max(len(on_route) - 1, 0)
    return [Stretch(wrong, int(run[0]), route.arcs[run],
                    max(int(np.searchsorted(on_route, run[0], side="right")) - 1, 0),
                    min(int(np.searchsorted(on_route, run[-1] + 1)), end)) for run in runs]


def cause(graph: RoadGraph, parts: list[Stretch], truth: Route) -> str:
    """What kind of mistake it mostly is, by metres."""
    true_roads: set[int] = set(graph.canonical_arc[truth.arcs].tolist())
    metres: dict[str, float] = {"left out": 1e-9}
    for part in parts:
        if not part.wrong:
            continue
        for arc in part.arcs.tolist():
            back: int = int(graph.reverse_arc[arc])
            if int(graph.canonical_arc[arc]) in true_roads:
                kind: str = "repeated"
            elif back >= 0 and int(graph.canonical_arc[back]) in true_roads:
                kind = "reversed"
            else:
                kind = "wrong road"
            metres[kind] = metres.get(kind, 0.0) + float(graph.arc_length[arc])
    return max(metres, key=lambda kind: metres[kind])
