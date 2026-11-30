"""Generate India's RTO district tables as TypeScript. Generated, not transcribed:
1,347 district codes across 38 states is well past the point where a typo would go
unnoticed until one state silently stopped matching."""
from __future__ import annotations
import json, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "reference/presidio/presidio-analyzer"))
from presidio_analyzer.predefined_recognizers import InVehicleRegistrationRecognizer  # noqa: E402

HEADER = '''/**
 * India vehicle-registration lookup tables.
 *
 * GENERATED -- do not edit. Regenerate with `make gen-in-vehicle`.
 * Source: presidio_analyzer in_vehicle_registration_recognizer.py
 */

export const stateRtoDistrictMap: Record<string, string[]> = {dmap};

export const twoFactorRegistrationPrefix: string[] = {prefix};

export const diplomaticCodes: string[] = {diplo};

export const foreignMissionCodes: number[] = {missions};
'''

def main() -> None:
    r = InVehicleRegistrationRecognizer()
    out = ROOT / "packages/presidio-web/src/validators/in-vehicle-data.ts"
    dmap = {k: sorted(v) for k, v in sorted(r.state_rto_district_map.items())}
    out.write_text(HEADER.format(
        dmap=json.dumps(dmap, indent=2, ensure_ascii=False),
        prefix=json.dumps(sorted(r.two_factor_registration_prefix)),
        diplo=json.dumps(sorted(r.in_vehicle_diplomatic_codes)),
        missions=json.dumps(sorted(r.in_vehicle_foreign_mission_codes)),
    ), encoding="utf-8")
    print(f"wrote {len(dmap)} states / {sum(len(v) for v in dmap.values())} districts")

if __name__ == "__main__":
    main()
