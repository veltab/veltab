import {
  Add,
  Backup,
  CameraAlt,
  ContentCopy,
  DarkMode,
  Delete,
  GridView,
  HelpOutlined,
  Language,
  LightMode,
  Logout,
  Menu as MenuIcon,
  Monitor,
  MoreVert,
  People,
  PlayArrow,
  Refresh,
  Restore,
  StopCircle,
  ViewList,
  Visibility,
  VisibilityOff,
  PanTool,
  Close,
  Search,
} from "@mui/icons-material";
import {
  AppBar,
  Avatar,
  Box,
  Button,
  Card,
  CardActions,
  CardContent,
  CardMedia,
  Checkbox,
  Chip,
  CssBaseline,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Divider,
  Drawer,
  Fab,
  FormControlLabel,
  IconButton,
  InputAdornment,
  LinearProgress,
  List,
  ListItem,
  ListItemButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Paper,
  Skeleton,
  Snackbar,
  Switch,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  ThemeProvider,
  ToggleButton,
  ToggleButtonGroup,
  Toolbar,
  Tooltip,
  Typography,
  createTheme,
  useMediaQuery,
} from "@mui/material";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAsk } from "@/components/ask";
import { api, type Profile, type User } from "@/lib/api";
import { useT } from "@/lib/i18n";

const drawerWidth = 248;

import { statusChip, useTakeover, type Toast } from "@/components/shared";

export function ProfileMenu({
  profile,
  canOperate,
  toast,
  onChanged,
}: {
  profile: Profile;
  canOperate: boolean;
  toast: Toast;
  onChanged: () => Promise<void>;
}) {
  const { t } = useT();
  const ask = useAsk();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = () => setAnchor(null);

  async function run(action: () => Promise<void>) {
    close();
    try {
      await action();
      await onChanged();
    } catch (err) {
      toast.show(err instanceof Error ? err.message : t.actionFailed, "error");
    }
  }

  return (
    <>
      <IconButton size="small" onClick={(e) => setAnchor(e.currentTarget)}>
        <MoreVert />
      </IconButton>
      <Menu anchorEl={anchor} open={anchor !== null} onClose={close}>
        <MenuItem
          onClick={() =>
            run(async () => {
              await navigator.clipboard.writeText(
                `${location.origin}/cdp/${profile.id}/json/version`,
              );
              toast.show(t.copiedCdp);
            })
          }
        >
          {t.copyCdp}
        </MenuItem>
        {canOperate && (
          <MenuItem
            onClick={() =>
              run(async () => {
                const result = await api.calibrate(profile.id);
                toast.show(result.changed ? t.calibrated : t.alreadyCalibrated);
              })
            }
          >
            {t.calibrate}
          </MenuItem>
        )}
        {canOperate && (
          <MenuItem
            onClick={async () => {
              close();
              const name = await ask.prompt({
                title: t.cloneTitle,
                description: t.cloneBody,
                label: t.cloneName,
                initial: `${profile.name}-copy`,
                confirmLabel: t.clone,
              });
              if (name) {
                await api.clone(profile.id, name);
                toast.show(t.cloneDone);
                await onChanged();
              }
            }}
          >
            {t.clone}
          </MenuItem>
        )}
        {canOperate && (
          <MenuItem
            onClick={async () => {
              close();
              const disk = await api.disk(profile.id);
              const confirmed = await ask.confirm({
                title: t.diskTitle,
                description: t.diskBody(
                  disk.totalMb,
                  disk.cacheMb,
                ),
                confirmLabel: t.clean,
              });
              if (confirmed) {
                await api.cleanCache(profile.id);
                toast.show(t.cacheCleaned);
              }
            }}
          >
            {t.disk}
          </MenuItem>
        )}
        {profile.controller === "human" && canOperate && (
          <MenuItem
            onClick={() =>
              run(async () => {
                await api.lease(profile.id, "release");
              })
            }
          >
            {t.releaseControl}
          </MenuItem>
        )}
        {canOperate && (
          <MenuItem
            sx={{ color: "error.main" }}
            onClick={async () => {
              close();
              const confirmed = await ask.confirm({
                title: t.deleteTitle(profile.name),
                description: t.deleteBody,
                confirmLabel: t.confirmDelete,
                destructive: true,
              });
              if (confirmed) {
                await api.deleteProfile(profile.id);
                await onChanged();
              }
            }}
          >
            {t.delete}
          </MenuItem>
        )}
      </Menu>
    </>
  );
}

export function ProfileCard({
  profile,
  canOperate,
  toast,
  onChanged,
  onSelect,
}: {
  profile: Profile;
  canOperate: boolean;
  toast: Toast;
  onChanged: () => Promise<void>;
  onSelect: () => void;
}) {
  const { t } = useT();
  const openTakeover = useTakeover(profile, toast, onChanged);
  const [thumbKey, setThumbKey] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setThumbKey((v) => v + 1), 30000);
    return () => clearInterval(timer);
  }, []);
  const chip = statusChip(profile, t);

  return (
    <Card
      sx={{
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        height: "100%",
        transition: "transform .18s ease, box-shadow .18s ease",
        "&:hover": { transform: "translateY(-2px)", boxShadow: 4 },
      }}
    >
      <Box sx={{ position: "relative", cursor: "pointer" }} onClick={onSelect}>
        {profile.running && profile.cdpReady ? (
          <CardMedia
            component="img"
            image={`/api/profiles/${profile.id}/screenshot?t=${thumbKey}`}
            alt={profile.name}
            sx={{ aspectRatio: "16/9", objectFit: "cover", objectPosition: "top" }}
          />
        ) : (
          <Box
            sx={{
              aspectRatio: "16/9",
              display: "grid",
              placeItems: "center",
              bgcolor: "action.hover",
            }}
          >
            <PlayArrow sx={{ fontSize: 48, color: "text.disabled" }} />
          </Box>
        )}
        <Chip
          size="small"
          color={chip.color}
          label={chip.label}
          sx={{ position: "absolute", top: 10, left: 10, backdropFilter: "blur(6px)" }}
        />
        {profile.viewers > 0 && (
          <Chip
            size="small"
            icon={<Visibility />}
            label={t.watching(profile.viewers)}
            sx={{ position: "absolute", top: 10, right: 10, backdropFilter: "blur(6px)" }}
          />
        )}
      </Box>
      <CardContent sx={{ pb: 1 }}>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
          <Typography
            variant="subtitle1"
            noWrap
            sx={{ flex: 1, cursor: "pointer", fontWeight: 600 }}
            onClick={onSelect}
          >
            {profile.name}
          </Typography>
          <ProfileMenu profile={profile} canOperate={canOperate} toast={toast} onChanged={onChanged} />
        </Box>
        <Typography variant="body2" color="text.secondary" noWrap>
          {profile.timezone} · {profile.lang}
          {profile.running && !profile.cdpReady ? ` · ${t.starting}` : ""}
        </Typography>
        <Typography variant="body2" color="text.secondary" noWrap>
          {profile.proxy ? `${t.viaProxy} ${profile.proxy}` : t.direct}
        </Typography>
        {(profile.tags ?? []).length > 0 ? (
          <Box sx={{ display: "flex", gap: 0.5, mt: 1, flexWrap: "wrap", minHeight: 24 }}>
            {profile.tags!.map((tag) => (
              <Chip key={tag} size="small" variant="outlined" label={tag} />
            ))}
          </Box>
        ) : (
          <Box sx={{ mt: 1, minHeight: 24 }} />
        )}
      </CardContent>
      <CardActions sx={{ px: 2, pb: 2, gap: 1, mt: "auto", "& .MuiButton-root": { minHeight: 40 } }}>
        {profile.running ? (
          <>
            <Button variant="contained" startIcon={<Visibility />} onClick={() => openTakeover("watch")} sx={{ flex: 1 }}>
              {t.watch}
            </Button>
            <Button
              variant="outlined"
              startIcon={<PanTool />}
              disabled={!canOperate}
              onClick={() => openTakeover("control")}
              sx={{ flex: 1, whiteSpace: "nowrap" }}
            >
              {t.takeover}
            </Button>
            <Tooltip title={t.stop}>
              <span>
                <IconButton
                  disabled={!canOperate}
                  onClick={async () => {
                    await api.action(profile.id, "stop");
                    await onChanged();
                  }}
                >
                  <StopCircle />
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title={t.screenshot}>
              <IconButton onClick={() => setThumbKey((v) => v + 1)}>
                <CameraAlt />
              </IconButton>
            </Tooltip>
          </>
        ) : (
          <Button
            variant="contained"
            startIcon={<PlayArrow />}
            disabled={!canOperate}
            sx={{ flex: 1 }}
            onClick={async () => {
              await api.action(profile.id, "start");
              await onChanged();
            }}
          >
            {t.start}
          </Button>
        )}
      </CardActions>
    </Card>
  );
}

export function ProfileRow({
  profile,
  canOperate,
  toast,
  onChanged,
  onSelect,
}: {
  profile: Profile;
  canOperate: boolean;
  toast: Toast;
  onChanged: () => Promise<void>;
  onSelect: () => void;
}) {
  const { t } = useT();
  const openTakeover = useTakeover(profile, toast, onChanged);
  const chip = statusChip(profile, t);
  return (
    <TableRow hover>
      <TableCell>
        <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
          <Box
            component="img"
            src={
              profile.running && profile.cdpReady
                ? `/api/profiles/${profile.id}/screenshot`
                : undefined
            }
            alt=""
            sx={{
              width: 112,
              aspectRatio: "16/9",
              objectFit: "cover",
              objectPosition: "top",
              borderRadius: 1.5,
              bgcolor: "action.hover",
              cursor: "pointer",
              display: { xs: "none", sm: "block" },
            }}
            onClick={onSelect}
          />
          <Box sx={{ minWidth: 0 }}>
            <Typography noWrap sx={{ cursor: "pointer", fontWeight: 600 }} onClick={onSelect}>
              {profile.name}
            </Typography>
            <Box sx={{ display: "flex", gap: 0.5, mt: 0.5, flexWrap: "wrap" }}>
              <Chip size="small" color={chip.color} label={chip.label} />
              {(profile.tags ?? []).map((tag) => (
                <Chip key={tag} size="small" variant="outlined" label={tag} />
              ))}
            </Box>
          </Box>
        </Box>
      </TableCell>
      <TableCell sx={{ display: { xs: "none", md: "table-cell" } }}>
        <Typography variant="body2">{profile.timezone}</Typography>
        <Typography variant="caption" color="text.secondary">
          {profile.lang} · {profile.proxy ? `${t.viaProxy} ${profile.proxy}` : t.direct}
        </Typography>
      </TableCell>
      <TableCell>
        {profile.running ? (
          <Box sx={{ display: "flex", gap: 1 }}>
            <Button size="small" variant="contained" onClick={() => openTakeover("watch")}>
              {t.watch}
            </Button>
            <Button size="small" variant="outlined" disabled={!canOperate} onClick={() => openTakeover("control")}>
              {t.takeover}
            </Button>
          </Box>
        ) : (
          <Button
            size="small"
            variant="contained"
            startIcon={<PlayArrow />}
            disabled={!canOperate}
            onClick={async () => {
              await api.action(profile.id, "start");
              await onChanged();
            }}
          >
            {t.start}
          </Button>
        )}
      </TableCell>
      <TableCell align="right">
        <ProfileMenu profile={profile} canOperate={canOperate} toast={toast} onChanged={onChanged} />
      </TableCell>
    </TableRow>
  );
}

export function DetailDrawer({
  profile,
  canOperate,
  toast,
  onChanged,
  onClose,
}: {
  profile: Profile;
  canOperate: boolean;
  toast: Toast;
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useT();
  const ask = useAsk();
  const openTakeover = useTakeover(profile, toast, onChanged);
  const [tab, setTab] = useState(0);
  const [snapshots, setSnapshots] = useState<{ name: string; size: number; createdAt: string }[]>([]);
  const [logs, setLogs] = useState("");
  const [checks, setChecks] = useState<{ name: string; status: string; detail: string }[]>([]);
  const [thumbKey, setThumbKey] = useState(0);
  const chip = statusChip(profile, t);

  const loadSnapshots = useCallback(() => {
    api.snapshots(profile.id).then((d) => setSnapshots(d.snapshots)).catch(() => undefined);
  }, [profile.id]);
  useEffect(loadSnapshots, [loadSnapshots]);
  useEffect(() => {
    if (tab === 1) api.logs(profile.id).then((d) => setLogs(d.logs)).catch(() => undefined);
    if (tab === 2 && profile.running)
      api.selfcheck(profile.id).then((d) => setChecks(d.checks)).catch(() => undefined);
  }, [tab, profile.id, profile.running]);

  const info: [string, string][] = [
    [t.detailTimezone, profile.timezone],
    [t.detailLanguage, profile.lang],
    [t.detailProxy, profile.proxy ?? t.direct],
    [t.detailFingerprint, profile.browserVersion ?? `seed ${profile.seed}`],
    [t.detailViewers, String(profile.viewers)],
    [t.detailCreated, new Date(profile.createdAt).toLocaleString()],
  ];

  return (
    <Drawer anchor="right" open onClose={onClose}>
      <Box sx={{ width: { xs: "100vw", sm: 460 }, maxWidth: "100vw" }}>
        <Toolbar sx={{ gap: 1.5 }}>
          <Typography variant="h6" noWrap sx={{ flex: 1, fontWeight: 700 }}>
            {profile.name}
          </Typography>
          <Chip size="small" color={chip.color} label={chip.label} />
          <IconButton onClick={onClose}>
            <Close />
          </IconButton>
        </Toolbar>
        <Divider />
        <Box sx={{ p: 2.5, display: "grid", gap: 2.5 }}>
          <Box sx={{ position: "relative", borderRadius: 3, overflow: "hidden", bgcolor: "action.hover" }}>
            {profile.running ? (
              <Box
                component="img"
                src={`/api/profiles/${profile.id}/screenshot?t=${thumbKey}`}
                alt={profile.name}
                sx={{ width: "100%", aspectRatio: "16/9", objectFit: "cover", objectPosition: "top", display: "block" }}
              />
            ) : (
              <Box sx={{ aspectRatio: "16/9", display: "grid", placeItems: "center" }}>
                <PlayArrow sx={{ fontSize: 48, color: "text.disabled" }} />
              </Box>
            )}
          </Box>
          <Box sx={{ display: "flex", gap: 1 }}>
            {profile.running ? (
              <>
                <Button variant="contained" startIcon={<Visibility />} sx={{ flex: 1 }} onClick={() => openTakeover("watch")}>
                  {t.watch}
                </Button>
                <Button variant="outlined" startIcon={<PanTool />} sx={{ flex: 1 }} disabled={!canOperate} onClick={() => openTakeover("control")}>
                  {t.takeover}
                </Button>
                <Button
                  color="inherit"
                  disabled={!canOperate}
                  onClick={async () => {
                    await api.action(profile.id, "stop");
                    await onChanged();
                  }}
                >
                  {t.stop}
                </Button>
              </>
            ) : (
              <Button
                variant="contained"
                startIcon={<PlayArrow />}
                sx={{ flex: 1 }}
                disabled={!canOperate}
                onClick={async () => {
                  await api.action(profile.id, "start");
                  await onChanged();
                }}
              >
                {t.start}
              </Button>
            )}
            <Tooltip title={t.screenshot}>
              <IconButton onClick={() => setThumbKey((v) => v + 1)}>
                <CameraAlt />
              </IconButton>
            </Tooltip>
          </Box>

          <Paper variant="outlined">
            <List dense disablePadding>
              {info.map(([label, value], index) => (
                <ListItem key={label} divider={index < info.length - 1}>
                  <ListItemText primary={label} slotProps={{ primary: { color: "text.secondary", variant: "body2" } }} />
                  <Typography variant="body2" noWrap sx={{ maxWidth: "60%", fontWeight: 500 }}>
                    {value}
                  </Typography>
                </ListItem>
              ))}
            </List>
          </Paper>

          <Box>
            <Tabs value={tab} onChange={(_, value) => setTab(value)}>
              <Tab label={t.snapshots} />
              <Tab label={t.logs} />
              <Tab label={t.selfcheck} />
            </Tabs>
            <Box sx={{ py: 2 }}>
              {tab === 0 && (
                <Box sx={{ display: "grid", gap: 1 }}>
                  {snapshots.length === 0 && (
                    <Typography color="text.secondary" variant="body2">
                      {t.noSnapshots}
                    </Typography>
                  )}
                  {snapshots.map((snapshot) => (
                    <Paper key={snapshot.name} variant="outlined" sx={{ px: 2, py: 1.25, display: "flex", alignItems: "center", gap: 2 }}>
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography variant="body2" sx={{ fontWeight: 500 }} noWrap>
                          {snapshot.name}
                        </Typography>
                        <Typography variant="caption" color="text.secondary">
                          {(snapshot.size / 1024 / 1024).toFixed(1)}MB
                        </Typography>
                      </Box>
                      <Button
                        size="small"
                        disabled={!canOperate}
                        onClick={async () => {
                          if (
                            await ask.confirm({
                              title: t.rollbackTitle,
                              description: t.rollbackBody,
                              confirmLabel: t.rollback,
                            })
                          ) {
                            await api.restoreSnapshot(profile.id, snapshot.name);
                            toast.show(t.rolledBack);
                            await onChanged();
                          }
                        }}
                      >
                        {t.rollback}
                      </Button>
                      <IconButton
                        size="small"
                        disabled={!canOperate}
                        onClick={async () => {
                          await api.deleteSnapshot(profile.id, snapshot.name);
                          loadSnapshots();
                        }}
                      >
                        <Delete fontSize="small" />
                      </IconButton>
                    </Paper>
                  ))}
                  <Button
                    variant="outlined"
                    startIcon={<CameraAlt />}
                    disabled={!canOperate}
                    onClick={async () => {
                      const label = await ask.prompt({
                        title: t.snapshotTitle,
                        description: t.snapshotBody,
                        label: t.snapshotLabel,
                        initial: "manual",
                        confirmLabel: t.saveSnapshot,
                      });
                      if (label === null) return;
                      await api.createSnapshot(profile.id, label);
                      loadSnapshots();
                      toast.show(t.snapshotDone);
                    }}
                  >
                    {t.newSnapshot}
                  </Button>
                </Box>
              )}
              {tab === 1 && (
                <Paper variant="outlined" sx={{ p: 2, maxHeight: 420, overflow: "auto" }}>
                  <Typography component="pre" variant="caption" sx={{ whiteSpace: "pre-wrap", m: 0 }}>
                    {logs || "—"}
                  </Typography>
                </Paper>
              )}
              {tab === 2 && (
                <List dense disablePadding>
                  {checks.map((check) => (
                    <ListItem key={check.name} disableGutters>
                      <ListItemText
                        primary={check.name}
                        secondary={check.detail}
                        slotProps={{ secondary: { noWrap: true } }}
                      />
                      <Chip
                        size="small"
                        label={check.status}
                        color={check.status === "pass" ? "success" : check.status === "fail" ? "error" : "warning"}
                      />
                    </ListItem>
                  ))}
                </List>
              )}
            </Box>
          </Box>
        </Box>
      </Box>
    </Drawer>
  );
}

