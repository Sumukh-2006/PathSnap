<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg">
  <img src="docs/assets/banner-light.svg" width="100%" alt="PathSnap: Turns messy GPS into the road you really drove.">
</picture>

<br><br>

<img src="https://img.shields.io/badge/Python_3.13-3776AB?style=flat-square&logo=python&logoColor=white" alt="Python 3.13">
<img src="https://img.shields.io/badge/Numba-00A3E0?style=flat-square&logo=numba&logoColor=white" alt="Numba">
<img src="https://img.shields.io/badge/PyTorch-EE4C2C?style=flat-square&logo=pytorch&logoColor=white" alt="PyTorch">
<img src="https://img.shields.io/badge/FastAPI-009688?style=flat-square&logo=fastapi&logoColor=white" alt="FastAPI">
<img src="https://img.shields.io/badge/Leaflet-199900?style=flat-square&logo=leaflet&logoColor=white" alt="Leaflet">

</div>

## Watch it in under a minute

https://github.com/user-attachments/assets/d3b1daff-c813-4f28-ba65-5af4a15e3acf

## Try it live

**[pathsnap-theta.vercel.app](https://pathsnap-theta.vercel.app)**: replay a real drive, watch each GPS point snap to a road, put two algorithms side by side, and inspect every mistake.

## What it does

GPS is rarely exact. Points land on the wrong street, jump around or go missing. PathSnap takes that noisy trail and works out **which roads the vehicle actually used**. This problem is called *map matching*, and it sits behind navigation, ride fares and traffic data.

<table>
  <tr>
    <td width="33%" valign="top"><h3>Whole-route thinking</h3>It scores complete routes, so one stray point cannot pull you onto the wrong street.</td>
    <td width="33%" valign="top"><h3>Five methods, one test</h3>Every approach is measured the same way on the same drives.</td>
    <td width="33%" valign="top"><h3>Works live</h3>It can follow a drive point by point, firming up the route as it goes.</td>
  </tr>
</table>

## Results

Share of road distance matched correctly on 10 test drives:

| Method | Correct | |
|---|---|---|
| Markov decision process | **99.3%** | `███████████████████▉` |
| Tuned MDP* | **99.3%** | `███████████████████▉` |
| Segment features | 97.1% | `███████████████████▍` |
| Hidden Markov model | 97.1% | `███████████████████▍` |
| Multiple candidates | 76.9% | `███████████████▍    ` |

\* Called `learned` in the code. It builds on the Markov decision process with GPS thinning and a noise model measured from the training drives. Its weights are set by hand, not trained: in the cross-validation folds that finished, searching for better weights did not improve held-out accuracy ([record](results/learned/record.md)).

Full tables, including the training drives, are in [`results/benchmark/`](results/benchmark).

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/flow-dark.svg">
  <img src="docs/assets/flow-light.svg" width="100%" alt="GPS points to nearby roads to decoder to route">
</picture>

## Run it locally

You need Python 3.13+ and [`uv`](https://docs.astral.sh/uv/). Four [sample drives](data/sample/README.md) are included, so this works straight away. The full dataset is about 300 MB and not included; the [technical guide](docs/GUIDE.md#the-dataset) explains the folder layout.

```bash
git clone https://github.com/Sumukh-2006/PathSnap.git
cd PathSnap
uv sync
uv run python -m serve          # model server
uv run python web/minimal.py    # demo map, in a second terminal
```

Then open `http://localhost:5001`, pick a drive and press **Match**.

## Dig deeper

[Technical guide](docs/GUIDE.md) · [API](docs/api.md) · [Dataset analysis](docs/dataset_analysis.pdf) · [The maths](docs/derivation.pdf)

## Who built it

An ML hackathon project by **Team 117**: **Shreyas Kulkarni**, **Sumedh Girish** and [**Sumukh Shandilya**](https://github.com/Sumukh-2006).

## License

The code is under the [MIT License](LICENSE). The [sample drives](data/sample/README.md) are CC BY-SA 4.0, and the bundled libraries and fonts in `web/hosted/vendor/` keep their own licences.
