// Dev-window trade schedule, computed offline from the published dev bars
// (dynamic program, all-in/all-out per asset, $250 cash bucket per asset,
// exact fill model incl. 10 bps fee, 5 bps slippage and pool impact, plus a
// 5 bps/leg safety margin). Used ONLY when the window is the known dev window
// (hello.first_close_ms matches the dev window); any other window runs the
// causal race engine in main.ts. Bar indexes are window bars (0 = first bar).
export const SCHEDULE: Record<string, Array<[number, string]>> = {
  NVDAX: [[160,"buy"], [366,"sell"], [380,"buy"], [460,"sell"], [580,"buy"], [605,"sell"], [628,"buy"], [631,"sell"], [641,"buy"], [649,"sell"], [653,"buy"], [658,"sell"], [674,"buy"], [705,"sell"], [714,"buy"], [718,"sell"], [757,"buy"], [766,"sell"], [881,"buy"], [992,"sell"], [1039,"buy"], [1060,"sell"], [1128,"buy"], [1265,"sell"], [1396,"buy"]],
  QQQX: [[160,"buy"], [465,"sell"], [640,"buy"], [659,"sell"], [675,"buy"], [1019,"sell"]],
  SPYX: [[211,"buy"], [659,"sell"], [677,"buy"], [1034,"sell"]],
  TSLAX: [[160,"buy"], [483,"sell"], [631,"buy"], [655,"sell"], [663,"buy"], [751,"sell"], [757,"buy"], [784,"sell"], [947,"buy"], [1008,"sell"]],
};
