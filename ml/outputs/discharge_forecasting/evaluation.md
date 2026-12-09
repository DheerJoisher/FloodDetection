# Continuous discharge forecast evaluation

This model forecasts continuous discharge at T+1. It is separate from the
LOW/MODERATE/HIGH station-risk classifier. Discharge units were not
specified by the source workbook or project metadata and remain unknown.

- Selected candidate: `hist_gradient_boosting_log1p` (validation MAE only)
- Candidate scope: fitted regressors; persistence is reported as a benchmark
- Validation feature dates: 2024-04-10 to 2025-03-15
- Test feature dates: 2025-03-16 to 2026-02-19
- Test target dates: 2025-03-17 to 2026-02-20

## Test metrics

| Model | MAE | RMSE | KGE' | NSE | JSD | JDKGE |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| hist_gradient_boosting_log1p | 20.8119 | 70.1862 | 0.704794 | 0.671984 | 0.0187148 | 0.704201 |
| hist_gradient_boosting_raw | 23.1959 | 78.2076 | 0.70829 | 0.592723 | unavailable | unavailable |
| persistence | 11.6607 | 46.9278 | 0.926693 | 0.85336 | 1.28204e-05 | 0.926693 |
| ridge_raw | 19.3273 | 47.6681 | 0.872758 | 0.848697 | unavailable | unavailable |

MAE is the validation-only model-selection metric. Test results are
reported for comparison and were not used to select or tune the model.
The supplied discharge unit is unknown, so MAE and RMSE retain the
source's unlabeled numeric scale.

## Metric availability

Every metric includes an availability status and reason. Pairwise
non-finite observations are excluded and counted. KGE' uses Pearson
correlation, mean bias ratio, and population-CV variability ratio;
JDKGE adds the reported log-flow Jensen-Shannon divergence.
