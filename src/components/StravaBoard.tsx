import {
  Activity,
  Check,
  Link2,
  LoaderCircle,
  LogOut,
  RefreshCw,
  Trophy,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDate, fromIsoDate } from "../lib/challenge";
import { allocateCatchUp, type DayCellStatus } from "../lib/catchUp";
import {
  activityToChallengeDate,
  cleanOAuthUrl,
  evaluateTarget,
  fetchActivities,
  fetchHealth,
  fetchLeaderboard,
  fetchMe,
  fetchRuns,
  fetchTargets,
  formatDateLabel,
  formatMovingTime,
  getSessionToken,
  getStravaConnectUrl,
  logout,
  readOAuthFeedback,
  setSessionToken,
  submitRun,
  type AuthAthlete,
  type ChallengeTarget,
  type LeaderboardEntry,
  type SharedRun,
  type StravaActivityOption,
} from "../lib/stravaApi";
import { cn } from "../lib/utils";
import { Button, Card } from "./ui/primitives";

type Status = "idle" | "loading" | "saving" | "error";

function TargetBadge({
  distanceKm,
  target,
}: {
  distanceKm: number;
  target: ChallengeTarget | undefined;
}) {
  if (!target || target.distanceKm <= 0 || target.type === "rest") {
    return (
      <span className="inline-flex rounded-full bg-primary/10 px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.08em] text-primary">
        Catch-up
      </span>
    );
  }

  const result = evaluateTarget(distanceKm, target);
  return (
    <span
      className={cn(
        "inline-flex rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-[0.08em]",
        result.status === "met" && "bg-signal/25 text-ink",
        result.status === "short" && "bg-destructive/15 text-destructive",
        (result.status === "rest" || result.status === "no-target") &&
          "bg-muted text-muted-foreground",
      )}
    >
      {result.label}
    </span>
  );
}

function targetSummary(target: ChallengeTarget | undefined): string {
  if (!target) return "Not set yet";
  if (target.distanceKm <= 0 || target.type === "rest") return "Rest day";
  const dice = target.diceValue ? ` · dice ${target.diceValue}` : "";
  return `${target.distanceKm} km${dice}`;
}

function cellLabel(status: DayCellStatus, sameDayKm: number, appliedKm: number): string {
  if (status === "miss") return "–";
  if (status === "caught-up") return appliedKm > 0 ? String(appliedKm) : "✓";
  if (sameDayKm > 0) return String(sameDayKm);
  return String(appliedKm);
}

function cellTitle(
  status: DayCellStatus,
  sameDayKm: number,
  appliedKm: number,
  targetKm: number,
): string {
  if (status === "met") return `${sameDayKm} / ${targetKm} km on the day`;
  if (status === "caught-up") {
    return sameDayKm > 0
      ? `${sameDayKm} km on the day, covered to ${targetKm} km with catch-up`
      : `Covered ${targetKm} km with catch-up`;
  }
  if (status === "short") return `${appliedKm} / ${targetKm} km (still short)`;
  return `Missed ${targetKm} km`;
}

export function StravaBoard() {
  const [status, setStatus] = useState<Status>("loading");
  const [message, setMessage] = useState<string | null>(null);
  const [apiReady, setApiReady] = useState(false);
  const [athlete, setAthlete] = useState<AuthAthlete | null>(null);
  const [activities, setActivities] = useState<StravaActivityOption[]>([]);
  const [runs, setRuns] = useState<SharedRun[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [targets, setTargets] = useState<ChallengeTarget[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const targetsByDate = useMemo(() => {
    const map = new Map<string, ChallengeTarget>();
    for (const target of targets) map.set(target.challengeDate, target);
    return map;
  }, [targets]);

  const todayIso = useMemo(() => {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, "0");
    const day = String(now.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }, []);

  const tomorrowIso = useMemo(() => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const year = tomorrow.getFullYear();
    const month = String(tomorrow.getMonth() + 1).padStart(2, "0");
    const day = String(tomorrow.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }, []);

  const todayTarget = targetsByDate.get(todayIso);
  const tomorrowTarget = targetsByDate.get(tomorrowIso);

  const runDayTargets = useMemo(
    () =>
      targets
        .filter((target) => target.distanceKm > 0 && target.challengeDate <= todayIso)
        .sort((a, b) => a.challengeDate.localeCompare(b.challengeDate)),
    [targets, todayIso],
  );

  const requiredKm = useMemo(
    () => Number(runDayTargets.reduce((sum, target) => sum + target.distanceKm, 0).toFixed(2)),
    [runDayTargets],
  );

  const distanceByAthleteDate = useMemo(() => {
    const map = new Map<string, number>();
    for (const run of runs) {
      const date = activityToChallengeDate(run.startDate);
      const key = `${run.athleteId}::${date}`;
      map.set(key, Number(((map.get(key) ?? 0) + run.distanceKm).toFixed(2)));
    }
    return map;
  }, [runs]);

  const catchUpByAthlete = useMemo(() => {
    const map = new Map<number, ReturnType<typeof allocateCatchUp>>();
    for (const entry of leaderboard) {
      const sameDayByDate = new Map<string, number>();
      for (const target of runDayTargets) {
        const distance =
          distanceByAthleteDate.get(`${entry.athleteId}::${target.challengeDate}`) ?? 0;
        if (distance > 0) sameDayByDate.set(target.challengeDate, distance);
      }
      map.set(
        entry.athleteId,
        allocateCatchUp(entry.totalDistanceKm, sameDayByDate, runDayTargets),
      );
    }
    return map;
  }, [leaderboard, runDayTargets, distanceByAthleteDate]);

  const queryMessage = useMemo(() => {
    const feedback = readOAuthFeedback();
    if (feedback.connected) return "Connected to Strava.";
    return feedback.error ? `Strava auth error: ${feedback.error}` : null;
  }, []);

  const refreshShared = useCallback(async () => {
    const [runsPayload, boardPayload, targetsPayload] = await Promise.all([
      fetchRuns(),
      fetchLeaderboard(),
      fetchTargets(),
    ]);
    setRuns(runsPayload.runs);
    setLeaderboard(boardPayload.leaderboard);
    setTargets(targetsPayload.targets);
  }, []);

  const refreshSession = useCallback(async () => {
    setStatus("loading");
    setMessage(queryMessage);
    try {
      await fetchHealth();
      setApiReady(true);

      const me = await fetchMe();
      if (me.authenticated && me.athlete) {
        setAthlete(me.athlete);
        try {
          const activityPayload = await fetchActivities();
          setActivities(activityPayload.activities);
          if (activityPayload.activities[0]) {
            setSelectedId(activityPayload.activities[0].id);
          }
        } catch (activityError) {
          setActivities([]);
          setSelectedId(null);
          setMessage(
            activityError instanceof Error
              ? activityError.message
              : "Connected, but Strava activities could not be loaded.",
          );
        }
      } else {
        if (getSessionToken()) setSessionToken(null);
        setAthlete(null);
        setActivities([]);
        setSelectedId(null);
      }

      await refreshShared();
      setStatus("idle");
    } catch (error) {
      setApiReady(false);
      setStatus("error");
      setMessage(
        error instanceof Error ? error.message : "Could not reach the shared Strava board.",
      );
    }
  }, [queryMessage, refreshShared]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refreshSession(), 0);
    return () => window.clearTimeout(timer);
  }, [refreshSession]);

  useEffect(() => {
    cleanOAuthUrl();
  }, []);

  async function handleLogout() {
    await logout();
    setAthlete(null);
    setActivities([]);
    setSelectedId(null);
    setMessage("Signed out of Strava.");
  }

  async function handleSubmit() {
    if (!selectedId) return;
    setStatus("saving");
    setMessage(null);
    try {
      const result = await submitRun(selectedId);
      await refreshShared();
      setStatus("idle");
      setMessage(
        result.created
          ? `Added “${result.run.name}” to the shared board.`
          : `Updated “${result.run.name}” on the shared board.`,
      );
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : "Could not submit activity");
    }
  }

  return (
    <section id="strava" aria-labelledby="strava-title">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Shared board</p>
          <h2 id="strava-title" className="section-title">
            Runs and targets
          </h2>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground sm:text-base">
            Office targets come from the dice recorder above. Uploaded runs show whether the day was
            met.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void refreshSession()}>
          <RefreshCw className="size-4" />
          Refresh
        </Button>
      </div>

      {message && (
        <p
          className={`mb-5 rounded-2xl border px-4 py-3 text-sm ${
            status === "error"
              ? "border-destructive/30 bg-destructive/10 text-destructive"
              : "border-border bg-muted text-foreground"
          }`}
          aria-live="polite"
        >
          {message}
        </p>
      )}

      <div className="mb-6 grid gap-3 sm:grid-cols-2">
        <Card className="lift-card px-4 py-3">
          <p className="text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground">
            Today
          </p>
          <p className="mt-1 font-display text-xl font-bold">{targetSummary(todayTarget)}</p>
          <p className="text-xs text-muted-foreground">
            {formatDate(new Date(`${todayIso}T12:00:00`))}
          </p>
        </Card>
        <Card className="lift-card px-4 py-3">
          <p className="text-xs font-bold uppercase tracking-[0.14em] text-muted-foreground">
            Tomorrow
          </p>
          <p className="mt-1 font-display text-xl font-bold">{targetSummary(tomorrowTarget)}</p>
          <p className="text-xs text-muted-foreground">
            {formatDate(new Date(`${tomorrowIso}T12:00:00`))}
          </p>
        </Card>
      </div>

      {!apiReady && status === "error" ? (
        <Card className="lift-card p-5 sm:p-6">
          <p className="text-sm leading-6 text-muted-foreground">
            The shared board is temporarily unavailable. Try again in a moment.
          </p>
        </Card>
      ) : (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-[1.05fr_0.95fr]">
          <Card className="lift-card p-5 sm:p-6">
            <p className="eyebrow">Your Strava</p>
            <h3 className="mt-2 font-display text-xl font-bold">Connect and upload</h3>

            {!athlete ? (
              <div className="mt-5 space-y-4">
                <p className="text-sm leading-6 text-muted-foreground">
                  If Strava is blocked at the office, connect from home or mobile, then upload the
                  run that counts.
                </p>
                <a
                  href={getStravaConnectUrl()}
                  className="inline-flex h-11 items-center justify-center gap-2 rounded-full bg-[#fc4c02] px-5 text-sm font-bold text-white transition hover:-translate-y-0.5 hover:brightness-110"
                >
                  <Link2 className="size-4" />
                  Connect with Strava
                </a>
              </div>
            ) : (
              <div className="mt-5 space-y-5">
                <div className="flex items-center justify-between gap-3 rounded-2xl bg-muted/70 p-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <img
                      src={athlete.avatar}
                      alt=""
                      className="size-12 rounded-full object-cover"
                    />
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{athlete.name}</p>
                      <p className="text-sm text-muted-foreground">Connected</p>
                    </div>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => void handleLogout()}>
                    <LogOut className="size-4" />
                    Sign out
                  </Button>
                </div>

                <div>
                  <div className="mb-3 flex items-center gap-2">
                    <Activity className="size-4 text-primary" />
                    <h4 className="font-display text-lg font-bold">Select an activity</h4>
                  </div>

                  {status === "loading" ? (
                    <p className="inline-flex items-center gap-2 text-sm text-muted-foreground">
                      <LoaderCircle className="size-4 animate-spin" />
                      Loading activities…
                    </p>
                  ) : activities.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      No recent activities found for this account.
                    </p>
                  ) : (
                    <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                      {activities.map((activity) => {
                        const selected = selectedId === activity.id;
                        const target = targetsByDate.get(
                          activityToChallengeDate(activity.startDate),
                        );
                        return (
                          <button
                            key={activity.id}
                            type="button"
                            onClick={() => setSelectedId(activity.id)}
                            className={`w-full rounded-2xl border px-4 py-3 text-left transition ${
                              selected
                                ? "border-primary bg-primary/[.08]"
                                : "border-border bg-card hover:bg-muted/60"
                            }`}
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <p className="font-semibold">{activity.name}</p>
                                <p className="mt-1 text-xs text-muted-foreground">
                                  {activity.type} · {formatDateLabel(activity.startDate)}
                                </p>
                              </div>
                              <p className="text-sm font-bold text-primary">
                                {activity.distanceKm} km
                              </p>
                            </div>
                            <div className="mt-2">
                              <TargetBadge distanceKm={activity.distanceKm} target={target} />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  <Button
                    className="mt-4 w-full sm:w-auto"
                    disabled={!selectedId || status === "saving"}
                    onClick={() => void handleSubmit()}
                  >
                    {status === "saving" ? (
                      <LoaderCircle className="size-4 animate-spin" />
                    ) : (
                      <Check className="size-4" />
                    )}
                    {status === "saving" ? "Adding…" : "Add to leaderboard"}
                  </Button>
                </div>
              </div>
            )}
          </Card>

          <Card className="lift-card p-5 sm:p-6">
            <div className="mb-4 flex items-center gap-2">
              <Trophy className="size-5 text-primary" />
              <h3 className="font-display text-xl font-bold">Standings</h3>
            </div>
            <p className="mb-4 text-sm text-muted-foreground">
              Ranked by challenge days met. Extra kilometres, including rest-day runs, fill earlier
              misses first.
            </p>
            {leaderboard.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No uploaded runs yet. Be the first to add one.
              </p>
            ) : (
              <div className="-mx-1 overflow-x-auto">
                <table className="w-full min-w-[22rem] border-collapse text-sm">
                  <thead>
                    <tr className="text-left text-[11px] font-bold uppercase tracking-[0.1em] text-muted-foreground">
                      <th className="px-1 pb-3">#</th>
                      <th className="px-1 pb-3">Runner</th>
                      <th className="px-1 pb-3 text-center">Met</th>
                      <th className="px-1 pb-3">Progress</th>
                      <th className="px-1 pb-3 text-right">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {leaderboard.map((entry, index) => {
                      const daysMet = entry.daysMet || 0;
                      const missing = entry.kmMissing ?? 0;
                      const required = entry.requiredKm ?? requiredKm;
                      const percent = required
                        ? Math.min(100, Math.round((entry.totalDistanceKm / required) * 100))
                        : 100;
                      return (
                        <tr key={entry.athleteId} className="border-t border-border align-top">
                          <td className="px-1 py-3">
                            <span className="grid size-7 place-items-center rounded-full bg-ink font-display text-xs font-black text-white">
                              {index + 1}
                            </span>
                          </td>
                          <td className="px-1 py-3">
                            <div className="flex items-center gap-2">
                              <img
                                src={entry.athleteAvatar}
                                alt=""
                                className="size-8 shrink-0 rounded-full object-cover"
                              />
                              <span className="truncate font-semibold">{entry.athleteName}</span>
                            </div>
                          </td>
                          <td className="px-1 py-3 text-center font-semibold">{daysMet}</td>
                          <td className="px-1 py-3">
                            <div className="min-w-[8rem]">
                              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                                <div
                                  className={cn(
                                    "h-full rounded-full",
                                    missing > 0 ? "bg-primary" : "bg-signal",
                                  )}
                                  style={{ width: `${percent}%` }}
                                />
                              </div>
                              <p className="mt-1 text-xs text-muted-foreground">
                                {entry.totalDistanceKm} / {required} km
                                {" · "}
                                {missing > 0 ? (
                                  <span className="font-semibold text-destructive">
                                    {missing} km behind
                                  </span>
                                ) : (
                                  <span className="font-semibold text-primary">caught up</span>
                                )}
                              </p>
                            </div>
                          </td>
                          <td className="px-1 py-3 text-right font-bold">
                            {entry.totalDistanceKm} km
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          </div>

          <Card className="lift-card p-5 sm:p-6">
            <h3 className="font-display text-xl font-bold">Daily results</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Published run days in order. Catch-up km covers earlier misses before later ones.
              Weekend runs count on Saturday.
            </p>
            {runDayTargets.length === 0 || leaderboard.length === 0 ? (
              <p className="mt-4 text-sm text-muted-foreground">
                No published run days with uploads yet.
              </p>
            ) : (
              <>
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full border-collapse text-center text-sm">
                    <thead>
                      <tr>
                        <th className="sticky left-0 z-10 bg-card px-2 pb-3 text-left text-[11px] font-bold uppercase tracking-[0.1em] text-muted-foreground">
                          Runner
                        </th>
                        {runDayTargets.map((target) => {
                          const date = fromIsoDate(target.challengeDate);
                          return (
                            <th key={target.challengeDate} className="px-1.5 pb-3">
                              <span className="block text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                                {formatDate(date, { weekday: "short" })}
                              </span>
                              <span className="block text-xs font-bold">
                                {formatDate(date, { day: "numeric" })}
                              </span>
                              <span className="block text-[10px] text-muted-foreground">
                                {target.distanceKm}k
                              </span>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      {leaderboard.map((entry) => {
                        const allocation = catchUpByAthlete.get(entry.athleteId);
                        const byDate = new Map(
                          (allocation?.days ?? []).map((day) => [day.challengeDate, day]),
                        );
                        return (
                          <tr key={entry.athleteId} className="border-t border-border">
                            <td className="sticky left-0 z-10 bg-card px-2 py-2 text-left">
                              <div className="flex items-center gap-2">
                                <img
                                  src={entry.athleteAvatar}
                                  alt=""
                                  className="size-7 shrink-0 rounded-full object-cover"
                                />
                                <span className="truncate text-xs font-semibold sm:text-sm">
                                  {entry.athleteName}
                                </span>
                              </div>
                            </td>
                            {runDayTargets.map((target) => {
                              const day = byDate.get(target.challengeDate);
                              const status = day?.status ?? "miss";
                              const sameDayKm = day?.sameDayKm ?? 0;
                              const appliedKm = day?.appliedKm ?? 0;
                              return (
                                <td key={target.challengeDate} className="px-1.5 py-2">
                                  <span
                                    title={cellTitle(
                                      status,
                                      sameDayKm,
                                      appliedKm,
                                      target.distanceKm,
                                    )}
                                    className={cn(
                                      "mx-auto flex h-8 min-w-[2.25rem] items-center justify-center rounded-lg text-[11px] font-bold",
                                      status === "met" && "bg-signal/25 text-ink",
                                      status === "caught-up" && "bg-primary/15 text-primary",
                                      status === "short" &&
                                        "bg-destructive/15 text-destructive",
                                      status === "miss" && "bg-muted text-muted-foreground",
                                    )}
                                  >
                                    {cellLabel(status, sameDayKm, appliedKm)}
                                  </span>
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-3 rounded bg-signal/25" /> Met on the day
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-3 rounded bg-primary/15" /> Caught up
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-3 rounded bg-destructive/15" /> Short
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-3 rounded bg-muted" /> Missed
                  </span>
                </div>
              </>
            )}
          </Card>

          <Card className="lift-card p-5 sm:p-6">
            <h3 className="font-display text-xl font-bold">Recent activity</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Rest-day and no-target runs count as catch-up toward earlier misses.
            </p>
            {runs.length === 0 ? (
              <p className="mt-4 text-sm text-muted-foreground">No runs uploaded yet.</p>
            ) : (
              <ul className="mt-3 divide-y divide-border">
                {runs.map((run) => {
                  const target = targetsByDate.get(activityToChallengeDate(run.startDate));
                  return (
                    <li key={run.id} className="flex items-center gap-3 py-3">
                      <img
                        src={run.athleteAvatar}
                        alt=""
                        className="size-9 shrink-0 rounded-full object-cover"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">
                          {run.athleteName}
                          <span className="font-normal text-muted-foreground">
                            {" · "}
                            {run.name}
                          </span>
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {formatDateLabel(run.startDate)} · {formatMovingTime(run.movingTimeSec)}
                        </p>
                      </div>
                      <span className="shrink-0 text-sm font-bold text-primary">
                        {run.distanceKm} km
                      </span>
                      <TargetBadge distanceKm={run.distanceKm} target={target} />
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>
      )}
    </section>
  );
}
