// The five algorithms in words. Numbers come from each one's
// hyperparameters.py; measured ones are filled in from /api/benchmark.

export const METHODS = [
  { id: "hmm", name: "Hidden Markov model", brief: "Weighs closeness against sensible driving distance, and works live.",
    paper: "Newson and Krumm, 2009",
    steps: ["Skips points too close to the last one it kept.",
      "Takes every road within 200 m as a candidate.",
      "Prefers roads near the point, measured against a typical GPS error of {sigma} m.",
      "Prefers steps whose driving distance is about the straight-line distance.",
      "Keeps the best chain of candidates. A road is settled once every chain that can still win agrees on it."] },
  { id: "mdp", name: "Markov decision process", brief: "Scores each step by distance, length, direction and turns.",
    paper: "Wöltche, 2023",
    steps: ["Simplifies the trail to its shape, within 5 m, and merges clusters of points.",
      "Takes up to 16 of the nearest roads for each remaining point.",
      "Rewards steps that stay close, match the length and direction of the trail, and avoid needless turns.",
      "Works backwards from the end of the drive to find the best sequence of steps."] },
  { id: "learned", name: "Tuned MDP", brief: "The MDP with thinning and a noise model measured from data.",
    paper: "This project, building on Wöltche",
    steps: ["Uses the same kind of decisions as the MDP.",
      "Thins the trail by an amount measured from the training drives, so noise is not mistaken for shape.",
      "Its weights are set by hand, not trained: searching for better ones did not help on drives it had not seen."] },
  { id: "segment", name: "Segment features", brief: "Matches only the key points, then compares road length and turns.",
    paper: "Yin, Shah, Wang and Zimmermann, 2018",
    steps: ["Keeps only the key points where the trail changes shape.",
      "Takes the 10 nearest roads for each key point.",
      "Joins them by the cheapest way to drive, counting road length, turns and distance from the trail."] },
  { id: "mcm", name: "Multiple candidates", brief: "Goes by closeness alone, remembering many routes at once.",
    paper: "Li, Wang, Li and Xu, 2023",
    steps: ["Scores roads within 30 m of a point: the closer, the better.",
      "Remembers many candidate routes and extends the best one that connects.",
      "Never looks at the driving direction, so the two sides of a street can score the same."] },
];
export const nameOf = Object.fromEntries(METHODS.map((m) => [m.id, m.name]));

export const CAUSES = {
  "wrong road": ["Wrong road", "It took a road the vehicle never drove."],
  "reversed": ["Wrong direction", "It chose the right street, but in the opposite direction."],
  "repeated": ["Road driven twice", "It drove a road on the true route more often than the vehicle did."],
  "left out": ["Road left out", "It skipped part of the road the vehicle drove."],
};

/** 0.99852 as "99.9%". Only a perfect match may read 100%. */
export function percent(share) {
  return share === 1 ? "100%" : Math.min(99.9, 100 * share).toFixed(1) + "%";
}
export const distance = (m) => m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`;
export const icon = (name) => `<svg aria-hidden="true"><use href="/vendor/icons.svg#${name}"/></svg>`;
