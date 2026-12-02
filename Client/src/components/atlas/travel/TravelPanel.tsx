/** Plan 12 S10 (F1, F2): the Atlas page's travel planner - the right-hand column the "Travel"
 * toggle opens (preview "At the table", `.tp`). Which campaign's party, where it is, "Place the
 * party", "Plan a route" (clicks on the map, AtlasPage routes them), the pace, the three big
 * numbers, the terrain bar, one row per day with its encounter check and a Roll, and "Set out".
 * While a journey runs: "Day 3 of 5 · Next day · Arrive now · Abandon".
 *
 * Lazily loaded by AtlasPage (never part of the viewer chunk). Reads and writes the table state
 * through useTableTopStore - the same store the Play page's date bar uses, so "Next day" here and
 * the bar's › are one action. */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { alpha, type Theme } from '@mui/material/styles';
import CloseIcon from '@mui/icons-material/Close';
import CasinoOutlinedIcon from '@mui/icons-material/CasinoOutlined';
import PlaceOutlinedIcon from '@mui/icons-material/PlaceOutlined';
import RouteIcon from '@mui/icons-material/Route';
import WarningAmberIcon from '@mui/icons-material/WarningAmber';
import { useTableTopStore } from '../../../store/useTableTopStore';
import { TERRAIN_INFO } from '../../../utils/travel';
import { TRAVEL_PACES, paceInfo } from '../../../utils/travelPaces';
import { formatDate } from '../../../utils/worldCalendar';
import { su } from '../../../theme/uiScale';
import { DISPLAY_FONT } from '../../../theme/editorTokens';
import type { Campaign } from '../../../types/campaign';
import type { TravelPace } from '../../../types/tableTop';
import { rollTravelEncounter } from './encounterRoll';
import type { TravelMode, TravelModel } from './travelModel';

const spx = (n: number) => `${su(n)}px`;
const MI = 1.609344;

export interface TravelPanelProps {
  worldId: string;
  model: TravelModel | null;
  /** The campaigns of this world. */
  campaigns: Campaign[];
  campaignId: string | null;
  onCampaignChange: (id: string) => void;
  mode: TravelMode;
  onModeChange: (mode: TravelMode) => void;
  /** The map the viewer is rooted in (where a click lands). */
  rootProjectId: string;
  mapName: (projectId: string) => string;
  mapHref: (projectId: string) => string;
  /** "Saltmere" / "1204, 880" - where the party stands, worked out by the page. */
  placeName: string | null;
  /** Distances in miles (the map's units are imperial) or km. */
  miles: boolean;
  onClose: () => void;
}

const lblSx = { fontSize: su(11), fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase' as const, color: 'text.secondary' };

export default function TravelPanel({ worldId, model, campaigns, campaignId, onCampaignChange, mode, onModeChange, rootProjectId, mapName, mapHref, placeName, miles, onClose }: TravelPanelProps) {
  const setDraftRoute = useTableTopStore((s) => s.setDraftRoute);
  const setOut = useTableTopStore((s) => s.setOut);
  const stepJourneyDay = useTableTopStore((s) => s.stepJourneyDay);
  const arrive = useTableTopStore((s) => s.arrive);
  const setJourney = useTableTopStore((s) => s.setJourney);
  const recordJourneyRoll = useTableTopStore((s) => s.recordJourneyRoll);
  const [paceLocal, setPaceLocal] = useState<TravelPace>('normal');
  /** Rolls made on a draft (before "Set out"), carried into the journey. Keyed by the plan's seed
   * + day count, so a re-planned route starts clean. */
  const [draftRolls, setDraftRolls] = useState<{ key: string; rolls: Record<number, string> }>({ key: '', rolls: {} });
  const [rolling, setRolling] = useState<number | null>(null);
  const [rollNote, setRollNote] = useState<{ day: number; text: string } | null>(null);

  const state = model?.state ?? null;
  const party = state?.party ?? null;
  const journey = model?.journey ?? null;
  const draft = model?.draft ?? null;
  const plan = model?.plan ?? null;
  const travelling = !!journey;
  const pace = journey?.pace ?? draft?.pace ?? paceLocal;
  const partyHere = !!party && party.projectId === rootProjectId;
  const planKey = plan ? `${plan.seed}:${plan.dayList.length}:${plan.km.toFixed(3)}` : '';
  const rolls = travelling ? (journey?.rolls ?? {}) : draftRolls.key === planKey ? draftRolls.rolls : {};

  // A route on a map the party has left is stale - drop the draft (not a running journey).
  useEffect(() => {
    if (model && draft && party && draft.projectId !== party.projectId && !travelling) setDraftRoute(model.campaignId, null);
  }, [model, draft, party, travelling, setDraftRoute]);

  const choosePace = (p: TravelPace) => {
    setPaceLocal(p);
    if (model && draft) setDraftRoute(model.campaignId, { ...draft, pace: p });
  };

  const startRoute = () => {
    if (!model || !party) return;
    setDraftRoute(model.campaignId, { projectId: party.projectId, route: [party.x, party.y], pace });
    onModeChange('route');
  };

  const doRoll = async (day: number, env: string[]) => {
    if (!model) return;
    setRolling(day);
    setRollNote(null);
    try {
      const r = await rollTravelEncounter(env, model.campaignId);
      if (!r.ok) setRollNote({ day, text: r.text });
      else if (travelling) recordJourneyRoll(model.campaignId, day, r.text);
      else setDraftRolls((cur) => ({ key: planKey, rolls: { ...(cur.key === planKey ? cur.rolls : {}), [day]: r.text } }));
    } catch {
      setRollNote({ day, text: "Couldn't roll a table." });
    } finally {
      setRolling(null);
    }
  };

  const doSetOut = () => {
    if (!model || !draft || !plan || !plan.dayList.length) return;
    setOut(model.campaignId, { projectId: draft.projectId, route: draft.route, pace: draft.pace, startDay: model.today, plan, rolls: { ...rolls }, ...(placeName ? { fromName: placeName } : {}) });
    onModeChange('idle');
  };

  const units = miles ? 'mi' : 'km';
  const dist = plan ? (miles ? plan.km / MI : plan.km) : 0;
  const distText = plan ? `${dist >= 100 ? Math.round(dist) : dist.toFixed(dist >= 10 ? 0 : 1)} ${units}` : '—';
  const endDate = model && plan && plan.dayList.length ? formatDate(model.calendar, (journey?.startDay ?? model.today) + plan.dayList.length, { era: false }) : null;
  const dayIdx = model?.dayIndex ?? null;
  const warnings = useMemo(() => {
    const w = [...(plan?.warnings ?? [])].filter((x) => !x.startsWith('Draw a route'));
    if (model?.gridStatus === 'error') w.push("This map's terrain could not be loaded - is it published?");
    return w;
  }, [plan, model?.gridStatus]);
  const canSetOut = !!plan && plan.dayList.length > 0 && !!draft && draft.route.length >= 4 && party?.projectId === draft.projectId && mode !== 'route';

  return (
    <Box
      data-testid="atlas-travel-panel"
      sx={(t: Theme) => ({
        width: su(340),
        flexShrink: 0,
        height: '100%',
        overflowY: 'auto',
        bgcolor: t.palette.editor.chrome,
        borderLeft: `1px solid ${t.palette.editor.chromeBorder}`,
        p: spx(16),
        display: 'grid',
        gap: spx(14),
        alignContent: 'start',
        animation: 'travelIn 180ms ease-out',
        '@keyframes travelIn': { from: { opacity: 0, transform: 'translateX(8px)' }, to: { opacity: 1, transform: 'none' } },
      })}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <Typography component="h2" sx={{ fontFamily: DISPLAY_FONT, fontSize: su(18), fontWeight: 700, flex: 1 }}>
          Travel planner
        </Typography>
        <IconButton size="small" onClick={onClose} aria-label="Close the travel planner" data-testid="travel-close">
          <CloseIcon sx={{ fontSize: su(18) }} />
        </IconButton>
      </Box>

      {/* Campaign */}
      {campaigns.length === 0 ? (
        <Typography sx={{ fontSize: su(12.5), color: 'text.secondary' }}>This world has no campaign yet. The party, the date and journeys belong to a campaign.</Typography>
      ) : (
        <Box sx={{ display: 'grid', gap: spx(4) }}>
          <Typography sx={lblSx}>Campaign</Typography>
          <Select size="small" value={campaignId ?? ''} onChange={(e) => onCampaignChange(String(e.target.value))} data-testid="travel-campaign" sx={{ fontSize: su(13) }}>
            {campaigns.map((c) => (
              <MenuItem key={c.id} value={c.id} sx={{ fontSize: su(13) }}>
                {c.name}
              </MenuItem>
            ))}
          </Select>
        </Box>
      )}

      {model && !state && <CircularProgress size={su(18)} />}

      {model && state && (
        <>
          {/* Where the party is */}
          <Box data-testid="travel-party-status" data-here={partyHere ? 'true' : 'false'} sx={{ display: 'grid', gap: spx(6) }}>
            {party ? (
              <Typography sx={{ fontSize: su(13) }}>
                The party is at <b>{placeName ?? `${Math.round(party.x)}, ${Math.round(party.y)}`}</b>
                {partyHere ? (
                  <> on this map.</>
                ) : (
                  <>
                    {' '}on{' '}
                    <Link component={RouterLink} to={mapHref(party.projectId)} data-testid="travel-party-map">
                      {mapName(party.projectId)}
                    </Link>
                    .
                  </>
                )}
              </Typography>
            ) : (
              <Typography sx={{ fontSize: su(13), color: 'text.secondary' }}>The party is not on the map yet.</Typography>
            )}
            {!travelling && (
              <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                <Button
                  size="small"
                  variant={mode === 'place' ? 'contained' : 'outlined'}
                  startIcon={<PlaceOutlinedIcon sx={{ fontSize: `${su(16)}px !important` }} />}
                  onClick={() => onModeChange(mode === 'place' ? 'idle' : 'place')}
                  data-testid="travel-place-party"
                  sx={{ textTransform: 'none', fontSize: su(12.5) }}
                >
                  {mode === 'place' ? 'Click the map…' : party ? 'Move the party' : 'Place the party'}
                </Button>
                <Tooltip title={partyHere ? '' : party ? 'The party is on another map - open it to plan from there' : 'Place the party first'}>
                  <span>
                    <Button
                      size="small"
                      variant={mode === 'route' ? 'contained' : 'outlined'}
                      startIcon={<RouteIcon sx={{ fontSize: `${su(16)}px !important` }} />}
                      disabled={!partyHere}
                      onClick={() => (mode === 'route' ? onModeChange('idle') : startRoute())}
                      data-testid="travel-plan-route"
                      sx={{ textTransform: 'none', fontSize: su(12.5) }}
                    >
                      {mode === 'route' ? 'Finish route' : draft && draft.route.length >= 4 ? 'Plan a new route' : 'Plan a route'}
                    </Button>
                  </span>
                </Tooltip>
              </Box>
            )}
            {mode === 'place' && <Hint>Click where the party is. Placing by hand starts a new trail.</Hint>}
            {mode === 'route' && <Hint>Click to add stops from the party. Double-click or Enter finishes, Backspace removes the last stop, Esc cancels.</Hint>}
          </Box>

          {/* While travelling */}
          {travelling && journey && plan && (
            <Box data-testid="travel-journey" sx={(t: Theme) => ({ display: 'grid', gap: spx(8), p: spx(10), borderRadius: spx(10), bgcolor: alpha(t.palette.warning.main, 0.1), border: `1px solid ${alpha(t.palette.warning.main, 0.35)}` })}>
              <Typography data-testid="travel-journey-day" sx={{ fontSize: su(13.5), fontWeight: 600 }}>
                Day {Math.min(dayIdx ?? 1, plan.dayList.length)} of {plan.dayList.length}
                <Box component="span" sx={{ color: 'text.secondary', fontWeight: 400 }}>
                  {' '}
                  · {paceInfo(journey.pace).label.toLowerCase()} pace{endDate ? ` · arrives ${endDate}` : ''}
                </Box>
              </Typography>
              <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                <Button size="small" variant="contained" disableElevation onClick={() => stepJourneyDay(model.campaignId)} data-testid="travel-next-day" sx={{ textTransform: 'none' }}>
                  Next day
                </Button>
                <Button size="small" variant="outlined" onClick={() => arrive(model.campaignId)} data-testid="travel-arrive" sx={{ textTransform: 'none' }}>
                  Arrive now
                </Button>
                <Button size="small" color="inherit" onClick={() => setJourney(model.campaignId, null)} data-testid="travel-abandon" sx={{ textTransform: 'none', color: 'text.secondary' }}>
                  Abandon
                </Button>
              </Box>
            </Box>
          )}

          {/* Pace */}
          <Box sx={{ display: 'grid', gap: spx(6) }}>
            <Typography sx={lblSx}>Pace</Typography>
            <Box role="radiogroup" aria-label="Travel pace" sx={(t: Theme) => ({ display: 'flex', flexWrap: 'wrap', gap: spx(2), p: spx(3), borderRadius: spx(9), bgcolor: alpha(t.palette.text.primary, 0.06) })}>
              {TRAVEL_PACES.map((p) => {
                const on = p.id === pace;
                return (
                  <ButtonBase
                    key={p.id}
                    role="radio"
                    aria-checked={on}
                    disabled={travelling}
                    onClick={() => choosePace(p.id)}
                    data-testid={`travel-pace-${p.id}`}
                    title={p.note}
                    sx={(t: Theme) => ({
                      flex: '1 0 auto',
                      px: spx(5),
                      height: su(26),
                      borderRadius: spx(7),
                      fontSize: su(11.5),
                      fontWeight: on ? 600 : 500,
                      color: on ? t.palette.text.primary : t.palette.text.secondary,
                      bgcolor: on ? t.palette.background.paper : 'transparent',
                      boxShadow: on ? `0 1px 2px ${alpha('#000', 0.18)}` : 'none',
                      transition: 'background-color 120ms ease',
                      '&.Mui-disabled': { opacity: on ? 1 : 0.45 },
                    })}
                  >
                    {p.label}
                  </ButtonBase>
                );
              })}
            </Box>
            <Typography sx={{ fontSize: su(11.5), color: 'text.secondary' }}>{paceInfo(pace).note}</Typography>
          </Box>

          {/* The numbers */}
          {plan && plan.dayList.length > 0 ? (
            <>
              <Box sx={{ display: 'flex', alignItems: 'baseline', gap: spx(18) }}>
                <BigNumber value={distText} label="distance" testId="travel-distance" />
                <BigNumber value={`${plan.days} ${plan.days === 1 ? 'day' : 'days'}`} label={`at ${paceInfo(plan.pace).label.toLowerCase()} pace`} testId="travel-days" />
                <BigNumber value={String(plan.encounterCount)} label="encounter rolls" testId="travel-encounters" />
              </Box>

              <Box sx={{ display: 'grid', gap: spx(6) }}>
                <Box data-testid="travel-terrain-bar" sx={{ display: 'flex', height: su(8), borderRadius: spx(8), overflow: 'hidden' }}>
                  {plan.mix.map((m) => (
                    <Box key={m.terrain} sx={{ width: `${m.share * 100}%`, bgcolor: TERRAIN_INFO[m.terrain].colour }} />
                  ))}
                </Box>
                <Box sx={{ display: 'flex', gap: spx(12), flexWrap: 'wrap', fontSize: su(11.5), color: 'text.secondary' }}>
                  {plan.mix
                    .filter((m) => m.share >= 0.02)
                    .map((m) => (
                      <Box key={m.terrain} component="span" sx={{ display: 'inline-flex', alignItems: 'center' }}>
                        <Box component="i" sx={{ display: 'inline-block', width: su(8), height: su(8), borderRadius: spx(2), mr: spx(5), bgcolor: TERRAIN_INFO[m.terrain].colour }} />
                        {TERRAIN_INFO[m.terrain].label} {Math.round(m.share * 100)}%
                      </Box>
                    ))}
                </Box>
              </Box>

              <Box sx={{ display: 'grid', gap: spx(5) }}>
                {plan.dayList.map((d) => {
                  const done = travelling && dayIdx !== null && d.index < dayIdx;
                  const today = travelling && dayIdx === d.index;
                  const rolled = rolls[d.index];
                  return (
                    <Box key={d.index}>
                      <Box
                        data-testid={`travel-day-${d.index}`}
                        data-encounter={d.encounter ? 'true' : 'false'}
                        data-today={today ? 'true' : undefined}
                        sx={(t: Theme) => ({
                          display: 'grid',
                          gridTemplateColumns: `${su(46)}px 1fr auto`,
                          gap: spx(8),
                          alignItems: 'center',
                          fontSize: su(12.5),
                          px: spx(10),
                          py: spx(6),
                          borderRadius: spx(8),
                          opacity: done ? 0.55 : 1,
                          bgcolor: d.encounter ? alpha('#e07a6a', 0.1) : alpha(t.palette.text.primary, 0.05),
                          border: `1px solid ${d.encounter ? alpha('#e07a6a', 0.35) : today ? alpha(t.palette.warning.main, 0.6) : 'transparent'}`,
                        })}
                      >
                        <Box component="em" sx={{ fontStyle: 'normal', color: 'text.disabled' }}>
                          Day {d.index}
                        </Box>
                        <Box component="span" sx={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: rolled ? 'normal' : 'nowrap', fontWeight: rolled ? 600 : 400, color: rolled ? (d.encounter ? 'error.main' : undefined) : undefined }} title={d.text}>
                          {rolled ?? d.text}
                        </Box>
                        {d.encounter ? (
                          <Box sx={{ display: 'flex', alignItems: 'center', gap: spx(4) }}>
                            {!rolled && (
                              <Box component="span" sx={{ color: 'error.main', fontWeight: 600, fontSize: su(11.5) }}>
                                Encounter
                              </Box>
                            )}
                            <Button
                              size="small"
                              variant="outlined"
                              color="inherit"
                              disabled={rolling !== null}
                              onClick={() => void doRoll(d.index, d.env)}
                              startIcon={rolling === d.index ? <CircularProgress size={su(11)} /> : <CasinoOutlinedIcon sx={{ fontSize: `${su(14)}px !important` }} />}
                              data-testid={`travel-day-${d.index}-roll`}
                              sx={{ minWidth: 0, height: su(26), px: spx(8), fontSize: su(11.5), textTransform: 'none' }}
                            >
                              {rolled ? 'Again' : 'Roll'}
                            </Button>
                          </Box>
                        ) : (
                          <Box component="span" sx={{ color: 'success.main', fontSize: su(11.5) }}>
                            Quiet
                          </Box>
                        )}
                      </Box>
                      {rollNote?.day === d.index && <Typography sx={{ fontSize: su(11.5), color: 'text.secondary', px: spx(10), pt: spx(3) }}>{rollNote.text}</Typography>}
                    </Box>
                  );
                })}
              </Box>
            </>
          ) : (
            !travelling && (
              <Typography sx={{ fontSize: su(12.5), color: 'text.secondary' }}>
                {model.gridStatus === 'loading' && draft && draft.route.length >= 4 ? 'Reading the land…' : partyHere ? 'Plan a route: click stops on the map, starting from the party.' : 'Place the party, then plan a route from it.'}
              </Typography>
            )
          )}

          {warnings.length > 0 && (
            <Box data-testid="travel-warnings" sx={{ display: 'grid', gap: spx(4) }}>
              {warnings.map((w) => (
                <Box key={w} sx={{ display: 'flex', gap: spx(6), alignItems: 'flex-start', fontSize: su(12), color: 'warning.main' }}>
                  <WarningAmberIcon sx={{ fontSize: su(15), mt: spx(1) }} />
                  <span>{w}</span>
                </Box>
              ))}
            </Box>
          )}

          {!travelling && plan && plan.dayList.length > 0 && (
            <Button variant="contained" disableElevation disabled={!canSetOut} onClick={doSetOut} data-testid="travel-set-out" sx={{ textTransform: 'none', fontWeight: 600, height: su(38) }}>
              Set out{endDate ? ` · ends ${endDate}` : ''}
            </Button>
          )}
        </>
      )}
      <Typography sx={{ fontSize: su(10.5), color: 'text.disabled' }} data-world={worldId}>
        The date, the party and the journey are shared with this campaign&apos;s Play page.
      </Typography>
    </Box>
  );
}

function BigNumber({ value, label, testId }: { value: string; label: string; testId: string }) {
  return (
    <Box data-testid={testId}>
      <Typography sx={{ fontFamily: DISPLAY_FONT, fontSize: su(26), fontWeight: 600, lineHeight: 1.1 }}>{value}</Typography>
      <Typography sx={{ fontSize: su(11.5), color: 'text.secondary' }}>{label}</Typography>
    </Box>
  );
}

function Hint({ children }: { children: ReactNode }) {
  return (
    <Typography data-testid="travel-hint" sx={(t: Theme) => ({ fontSize: su(12), color: 'text.secondary', px: spx(10), py: spx(6), borderRadius: spx(8), bgcolor: alpha(t.palette.primary.main, 0.08) })}>
      {children}
    </Typography>
  );
}
