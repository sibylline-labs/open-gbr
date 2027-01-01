---
title: Known Limitations
description: Honest operational boundaries, accreditation gates, and current fare-engine scope limits for Open GBR's ticketing and fulfilment stack.
pillar: Fares & Ticketing
tier: known-limitations
---

Open GBR is transparent about the boundary between what its MIT-licensed software delivers today and what requires formal rail-industry accreditation or commercial contracts.

## Accreditation & Live Barrier Boundaries

- **Test barcodes only (`IssuingSystemID = "ZZ"`):** `RspTestSigner` signs `RSPS3001` Type 06 barcodes with ephemeral or deterministic test keys and watermarks every artefact `TEST / UNACCREDITED ISSUER — NOT VALID FOR TRAVEL`. They will not open `CUBIC` or `Scheidt & Bachmann` station barriers. Production keys require formal RDG/RSP TIS accreditation or integration through an accredited TIS partner (see [Six Real Walls](/docs/platform/six-real-walls)).
- **Simulated industry reservation & clearing ports:** Live `RARS2` Advance seat-bucket quotas, `RCS` (`RSPS2001`) retailer channel permissions, `ToD` (`CTR`) station collection codes, and production `LENNON` clearing files are gated behind accredited industry contracts. In Open GBR, these ports are backed by deterministic, fault-injected Rail Twins (`packages/rail-twins`).

## Fares, Quotas & Fulfilment Bounds

- **Advance ticket availability:** Because live `RARS2` seat quotas are not publicly open on Rail Data Marketplace, Advance fares are labelled as requiring live quota availability rather than inventing fake seat counts.
- **Local zero-key seed pack vs R2 published timetable:** Without a published timetable loaded into `TIMETABLE_R2`, `open-gbr-journey` uses its built-in 3-corridor seed pack (`PAD–CDF`, `KGX–DHM/EDB`, `EUS–MAN/GLC`) plus modelled fallback timetables across all 2,632 GB stations (`dataSource: "modelled"`).
- **Google Wallet save-link length:** Google documents 1,800 characters as the safe URL length for `https://pay.google.com/gp/v/save/<jwt>` links; a full multi-leg rail pass JWT can exceed that threshold, so operators enabling Google Wallet signing should test save links in their target mobile browsers.
- **Delay Repay authority:** `GET /v1/stations/:crs/delay-repay` provides an integer-pence estimate based on Darwin's observed arrival or departure delay; in live rail operations, the train operator decides final claims on verified actual arrival time.
