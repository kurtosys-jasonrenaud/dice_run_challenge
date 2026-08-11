/** Apply total uploaded km to published run-day targets in date order. */

export type DayCellStatus = "met" | "caught-up" | "short" | "miss";

export interface CatchUpTarget {
  challengeDate: string;
  distanceKm: number;
}

export interface DayAllocation {
  challengeDate: string;
  targetKm: number;
  sameDayKm: number;
  appliedKm: number;
  status: DayCellStatus;
}

export interface CatchUpResult {
  days: DayAllocation[];
  daysMet: number;
  daysShort: number;
  requiredKm: number;
  kmMissing: number;
}

/**
 * Extra km (including rest-day / no-target runs) fills earlier shortfalls first.
 * Same-day distance is still recorded for display; status reflects whether the
 * target was covered by that day alone or with catch-up from the overall pool.
 */
export function allocateCatchUp(
  totalKm: number,
  sameDayByDate: Map<string, number>,
  runDayTargets: CatchUpTarget[],
): CatchUpResult {
  const targets = [...runDayTargets]
    .filter((target) => target.distanceKm > 0)
    .sort((a, b) => a.challengeDate.localeCompare(b.challengeDate));

  const requiredKm = Number(
    targets.reduce((sum, target) => sum + target.distanceKm, 0).toFixed(2),
  );

  let bank = Math.max(0, totalKm);
  const days: DayAllocation[] = [];
  let daysMet = 0;
  let daysShort = 0;

  for (const target of targets) {
    const sameDayKm = Number((sameDayByDate.get(target.challengeDate) ?? 0).toFixed(2));
    const appliedKm = Number(Math.min(bank, target.distanceKm).toFixed(2));
    bank = Number((bank - appliedKm).toFixed(2));

    let status: DayCellStatus;
    if (appliedKm + 0.05 >= target.distanceKm) {
      status = sameDayKm + 0.05 >= target.distanceKm ? "met" : "caught-up";
      daysMet += 1;
    } else if (appliedKm > 0) {
      status = "short";
      daysShort += 1;
    } else {
      status = "miss";
    }

    days.push({
      challengeDate: target.challengeDate,
      targetKm: target.distanceKm,
      sameDayKm,
      appliedKm,
      status,
    });
  }

  return {
    days,
    daysMet,
    daysShort,
    requiredKm,
    kmMissing: Math.max(0, Number((requiredKm - totalKm).toFixed(2))),
  };
}
