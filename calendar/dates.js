/* dates.js — US news dates copied by hand from the publishers' own timetables, because these pages refuse programs or are PDFs.
   Read on 2026-12-28. RE-READ when a publisher changes its plans (a government shutdown moves many), and every December for the new year. */
'use strict';
const READ = '2026-12-28';
/* One number per month, January first. [] = none that month. From the White House timetable (OMB, "Principal Federal Economic Indicators for 2027"). */
const OMB = 'https://www.whitehouse.gov/wp-content/uploads/2026/10/FY2027-PFEI.pdf';
const BY_MONTH = {
  2027: {
    jobs:     [8, 5, 5, 2, 7, 4, 2, 6, 3, 8, 5, 3],
    ppi:      [14, 12, 12, 14, 13, 11, 15, 10, 10, 15, 12, 15],
    cpi:      [13, 11, 10, 13, 12, 10, 14, 11, 14, 14, 10, 10],
    eci:      [29, 0, 0, 30, 0, 0, 30, 0, 0, 29, 0, 0],
    imports:  [15, 17, 17, 16, 14, 16, 16, 13, 17, 19, 16, 16],
    industry: [15, 17, 15, 15, 17, 16, 16, 17, 16, 18, 17, 16],
    credit:   [8, 5, 5, 7, 7, 7, 8, 6, 8, 7, 5, 7],
  },
};
/* Whole dates. JOLTS: bls.gov/schedule. FHFA: fhfa.gov/data/hpi. ISM: ismworld.org report calendar. ADP: adpemploymentreport.com.
   Michigan and the Conference Board only announce the next one, so the server reads theirs; these two are just the first. */
const DAYS = {
  jolts:   ['2026-12-01', '2027-01-05', '2027-02-02', '2027-03-09', '2027-03-30', '2027-05-04', '2027-06-02', '2027-06-29', '2027-08-03', '2027-08-31', '2027-10-05', '2027-11-02', '2027-12-01'],
  houses:  ['2026-12-29', '2027-01-26', '2027-02-23', '2027-03-30', '2027-04-27', '2027-05-25', '2027-06-29', '2027-07-27', '2027-08-31', '2027-09-28', '2027-10-26', '2027-11-30', '2027-12-28'],
  ismMfg:  ['2027-01-05', '2027-02-01', '2027-03-01', '2027-04-01', '2027-05-03', '2027-06-01', '2027-07-01', '2027-08-02', '2027-09-01', '2027-10-01', '2027-11-01', '2027-12-01'],
  ismSvc:  ['2027-01-07', '2027-02-03', '2027-03-03', '2027-04-05', '2027-05-05', '2027-06-03', '2027-07-06', '2027-08-04', '2027-09-03', '2027-10-05', '2027-11-03', '2027-12-03'],
  adp:     ['2027-01-06', '2027-02-03', '2027-03-03', '2027-03-31', '2027-05-05', '2027-06-03', '2027-06-30', '2027-08-04', '2027-09-01', '2027-10-06', '2027-11-03', '2027-12-01'],
  michigan: ['2027-01-08'],
  confidence: ['2027-01-26'],
};
/* US bank holidays, from the Federal Reserve (K.8). A Saturday holiday leaves the banks open, so it is not listed. */
const HOLIDAYS = ['2026-12-25', '2027-01-01', '2027-01-18', '2027-02-15', '2027-05-31', '2027-07-05', '2027-09-06', '2027-10-11', '2027-11-11', '2027-11-25'];
/* Oil stocks come out Wednesday 10:30, except these (EIA schedule): the day they move to, at noon. */
const OIL_MOVED = { '2027-01-20': '2027-01-21', '2027-02-17': '2027-02-18', '2027-06-02': '2027-06-03', '2027-07-07': '2027-07-08', '2027-09-08': '2027-09-09', '2027-10-13': '2027-10-14' };
/* Gas storage comes out Thursday 10:30, except these: Wednesday at noon (EIA schedule, same as the White House timetable). */
const GAS_MOVED = { '2026-12-24': '2026-12-23', '2027-11-11': '2027-11-10', '2027-11-25': '2027-11-24' };
/* Unemployment claims come out Thursday 8:30, or Wednesday when Thursday is a bank holiday. The Labor Department's own report shows this one moved too. */
const CLAIMS_MOVED = { '2026-12-24': '2026-12-23' };
module.exports = { CLAIMS_MOVED, READ, OMB, BY_MONTH, DAYS, HOLIDAYS, OIL_MOVED, GAS_MOVED };
