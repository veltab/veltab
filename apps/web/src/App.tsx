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
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAsk } from "@/components/ask";
import { api, type Profile, type User } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { ToastBar, useToast } from "@/components/shared";
import { ProfileCard, ProfileRow } from "@/components/profile";

const DetailDrawer = lazy(() =>
  import("@/components/profile").then((m) => ({ default: m.DetailDrawer })),
);
const CreateDialog = lazy(() =>
  import("@/components/create-dialog").then((m) => ({
    default: m.CreateDialog,
  })),
);
const UsersPage = lazy(() =>
  import("@/components/users-page").then((m) => ({ default: m.UsersPage })),
);

const drawerWidth = 224;

export default function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [dark, setDark] = useState(
    () => localStorage.getItem("veltab-theme") !== "light",
  );
  const theme = useMemo(
    () =>
      createTheme({
        palette: {
          mode: dark ? "dark" : "light",
          primary: { main: "#5e6ad2", light: "#6c7bff" },
          secondary: { main: "#38bdf8" },
          background: dark
            ? { default: "#090b0f", paper: "#12151c" }
            : { default: "#f4f6fb", paper: "#ffffff" },
        },
        shape: { borderRadius: 12 },
        typography: {
          fontFamily:
            'Geist, Inter, "HarmonyOS Sans SC", "PingFang SC", sans-serif',
        },
        components: {
          MuiButton: { styleOverrides: { root: { textTransform: "none" } } },
          MuiCard: {
            styleOverrides: {
              root: {
                border: "1px solid",
                borderColor: dark ? "rgba(255,255,255,.06)" : "rgba(15,23,42,.08)",
                boxShadow: "none",
              },
            },
          },
        },
      }),
    [dark],
  );

  useEffect(() => {
    api
      .me()
      .then((data) => setUser(data.user))
      .catch(() => setUser(null));
  }, []);

  const toggleTheme = () => {
    setDark((value) => {
      localStorage.setItem("veltab-theme", value ? "light" : "dark");
      return !value;
    });
  };

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      {user === undefined ? (
        <LinearProgress />
      ) : user === null ? (
        <Login dark={dark} onToggleTheme={toggleTheme} onLogin={setUser} />
      ) : (
        <Console
          user={user}
          dark={dark}
          onToggleTheme={toggleTheme}
          onLogout={async () => {
            await api.logout();
            setUser(null);
          }}
        />
      )}
    </ThemeProvider>
  );
}

function Wordmark({ size = 22 }: { size?: number }) {
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
      <img src="/logo.svg" width={size + 6} height={size + 6} alt="" />
      <Typography sx={{ fontSize: size, fontWeight: 700, letterSpacing: -0.5 }}>
        Veltab
      </Typography>
    </Box>
  );
}

function LocaleButton() {
  const { locale, setLocale } = useT();
  return (
    <Button
      size="small"
      color="inherit"
      startIcon={<Language />}
      onClick={() => setLocale(locale === "zh-CN" ? "en" : "zh-CN")}
    >
      {locale === "zh-CN" ? "EN" : "中文"}
    </Button>
  );
}

function Login({
  dark,
  onToggleTheme,
  onLogin,
}: {
  dark: boolean;
  onToggleTheme: () => void;
  onLogin: (user: User) => void;
}) {
  const { t } = useT();
  const toast = useToast();
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await api.login(username, password);
      const data = await api.me();
      onLogin(data.user);
    } catch (err) {
      toast.show(err instanceof Error ? err.message : t.loginFailed, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Box
      sx={{
        minHeight: "100vh",
        display: "grid",
        placeItems: "center",
        p: 2,
        background: (theme) =>
          `radial-gradient(720px 420px at 50% -10%, ${
            theme.palette.mode === "dark"
              ? "rgba(56,189,248,.16)"
              : "rgba(56,189,248,.18)"
          }, transparent 65%)`,
      }}
    >
      <Box sx={{ position: "absolute", top: 12, right: 12, display: "flex", gap: 0.5 }}>
        <LocaleButton />
        <IconButton onClick={onToggleTheme}>
          {dark ? <LightMode /> : <DarkMode />}
        </IconButton>
      </Box>
      <Card sx={{ width: "100%", maxWidth: 400, p: 1 }}>
        <CardContent>
          <Wordmark size={30} />
          <Typography color="text.secondary" sx={{ mt: 0.5, mb: 3 }}>
            {t.tagline}
          </Typography>
          <Box component="form" onSubmit={submit} sx={{ display: "grid", gap: 2 }}>
            <TextField
              label={t.username}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              fullWidth
            />
            <TextField
              label={t.password}
              type={show ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t.passwordPlaceholder}
              autoComplete="current-password"
              fullWidth
              autoFocus
              slotProps={{
                input: {
                  endAdornment: (
                    <InputAdornment position="end">
                      <IconButton
                        edge="end"
                        aria-label={show ? t.hidePassword : t.showPassword}
                        onClick={() => setShow(!show)}
                      >
                        {show ? <VisibilityOff /> : <Visibility />}
                      </IconButton>
                    </InputAdornment>
                  ),
                },
              }}
            />
            <Button type="submit" variant="contained" size="large" disabled={busy || !password}>
              {t.login}
            </Button>
          </Box>
        </CardContent>
      </Card>
      <ToastBar toast={toast} />
    </Box>
  );
}

function Console({
  user,
  dark,
  onToggleTheme,
  onLogout,
}: {
  user: User;
  dark: boolean;
  onToggleTheme: () => void;
  onLogout: () => void;
}) {
  const { t } = useT();
  const ask = useAsk();
  const toast = useToast();
  const isMobile = useMediaQuery("(max-width:900px)");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [page, setPage] = useState<"browsers" | "users">("browsers");
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [filter, setFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [view, setViewState] = useState<"list" | "grid">(() =>
    localStorage.getItem("veltab-view") === "list" ? "list" : "grid",
  );
  const [selected, setSelected] = useState<Profile | null>(null);
  const [creating, setCreating] = useState(false);
  const [helping, setHelping] = useState(false);
  const restoreRef = useRef<HTMLInputElement>(null);
  const isAdmin = user.role === "admin";
  const canOperate = user.role !== "viewer";

  const setView = (next: "list" | "grid") => {
    localStorage.setItem("veltab-view", next);
    setViewState(next);
  };

  const refresh = useCallback(async () => {
    try {
      const data = await api.profiles();
      setProfiles(data.profiles);
    } catch (err) {
      if (err instanceof Error && err.message.toLowerCase().includes("unauthorized")) {
        onLogout();
        return;
      }
      toast.show(err instanceof Error ? err.message : t.loadFailed, "error");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, 8000);
    return () => clearInterval(timer);
  }, [refresh]);

  const running = profiles?.filter((p) => p.running).length ?? 0;
  const visible = (profiles ?? []).filter((profile) => {
    const query = filter.trim().toLowerCase();
    const matchesQuery =
      !query ||
      profile.name.toLowerCase().includes(query) ||
      (profile.tags ?? []).some((tag) => tag.toLowerCase().includes(query)) ||
      profile.timezone.toLowerCase().includes(query);
    const matchesStatus =
      statusFilter === "all" ||
      (statusFilter === "stopped" && !profile.running) ||
      (statusFilter === "automation" && profile.controller === "automation") ||
      (statusFilter === "idle" &&
        profile.running &&
        profile.controller === "idle");
    return matchesQuery && matchesStatus;
  });

  async function backup() {
    const password = await ask.prompt({
      title: t.backupTitle,
      description: t.backupBody,
      label: t.backupPassword,
      password: true,
      confirmLabel: t.downloadBackup,
    });
    if (password === null) return;
    if (
      !password &&
      !(await ask.confirm({
        title: t.backupPlainTitle,
        description: t.backupPlainBody,
        confirmLabel: t.backupPlainConfirm,
        destructive: true,
      }))
    ) {
      return;
    }
    try {
      const blob = password
        ? await api.backupEncrypted(password)
        : await api.backupPlain();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = password ? "veltab-backup.tar.gz.enc" : "veltab-backup.tar.gz";
      link.click();
      URL.revokeObjectURL(url);
      toast.show(t.backupDone);
    } catch {
      toast.show(t.backupFailed, "error");
    }
  }

  async function restore(file: File) {
    const password = await ask.prompt({
      title: t.restoreTitle,
      description: t.restoreBody,
      label: t.restorePassword,
      password: true,
      confirmLabel: t.startRestore,
    });
    if (password === null) return;
    try {
      const result = await api.restore(file, password);
      toast.show(
        t.restoreDone(result.restored.join(", "), result.skipped.join(", ")),
      );
      await refresh();
    } catch (err) {
      toast.show(err instanceof Error ? err.message : t.restoreFailed, "error");
    }
  }

  const nav = (
    <Box sx={{ display: "flex", flexDirection: "column", height: "100%" }}>
      <Box sx={{ px: 3, py: 2.5 }}>
        <Wordmark />
      </Box>
      <List sx={{ px: 1.5, flex: 1 }}>
        <ListItem disablePadding>
          <ListItemButton
            selected={page === "browsers"}
            onClick={() => {
              setPage("browsers");
              setMobileOpen(false);
            }}
            sx={{ borderRadius: 3 }}
          >
            <ListItemIcon sx={{ minWidth: 40 }}>
              <Monitor />
            </ListItemIcon>
            <ListItemText primary={t.browsers} />
            <Chip size="small" label={profiles?.length ?? "…"} />
          </ListItemButton>
        </ListItem>
        {isAdmin && (
          <ListItem disablePadding>
            <ListItemButton
              selected={page === "users"}
              onClick={() => {
                setPage("users");
                setMobileOpen(false);
              }}
              sx={{ borderRadius: 3 }}
            >
              <ListItemIcon sx={{ minWidth: 40 }}>
                <People />
              </ListItemIcon>
              <ListItemText primary={t.users} />
            </ListItemButton>
          </ListItem>
        )}
        {isAdmin && (
          <>
            <ListItem disablePadding>
              <ListItemButton onClick={backup} sx={{ borderRadius: 3 }}>
                <ListItemIcon sx={{ minWidth: 40 }}>
                  <Backup />
                </ListItemIcon>
                <ListItemText primary={t.backup} />
              </ListItemButton>
            </ListItem>
            <ListItem disablePadding>
              <ListItemButton
                onClick={() => restoreRef.current?.click()}
                sx={{ borderRadius: 3 }}
              >
                <ListItemIcon sx={{ minWidth: 40 }}>
                  <Restore />
                </ListItemIcon>
                <ListItemText primary={t.restore} />
              </ListItemButton>
            </ListItem>
            <input
              ref={restoreRef}
              type="file"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void restore(file);
                e.target.value = "";
              }}
            />
          </>
        )}
        <ListItem disablePadding>
          <ListItemButton onClick={() => setHelping(true)} sx={{ borderRadius: 3 }}>
            <ListItemIcon sx={{ minWidth: 40 }}>
              <HelpOutlined />
            </ListItemIcon>
            <ListItemText primary={t.help} />
          </ListItemButton>
        </ListItem>
      </List>
      <Divider />
      <Box sx={{ p: 2, display: "grid", gap: 1.5 }}>
        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <LocaleButton />
          <IconButton onClick={onToggleTheme} size="small">
            {dark ? <LightMode /> : <DarkMode />}
          </IconButton>
        </Box>
        <Box sx={{ display: "flex", alignItems: "center", gap: 1.5 }}>
          <Avatar sx={{ width: 34, height: 34, bgcolor: "primary.main", color: "primary.contrastText", fontSize: 14 }}>
            {user.username.slice(0, 1).toUpperCase()}
          </Avatar>
          <Box sx={{ minWidth: 0, flex: 1 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap>
              {user.username}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {user.role}
            </Typography>
          </Box>
          <Tooltip title={t.logout}>
            <IconButton onClick={onLogout} size="small">
              <Logout />
            </IconButton>
          </Tooltip>
        </Box>
      </Box>
    </Box>
  );

  return (
    <Box sx={{ display: "flex", minHeight: "100vh" }}>
      <AppBar
        position="fixed"
        color="inherit"
        elevation={0}
        sx={{
          width: { md: `calc(100% - ${drawerWidth}px)` },
          ml: { md: `${drawerWidth}px` },
          borderBottom: "1px solid",
          borderColor: "divider",
          bgcolor: "background.default",
        }}
      >
        <Toolbar sx={{ gap: 1.5, flexWrap: "wrap", py: 1 }}>
          {isMobile && (
            <IconButton edge="start" onClick={() => setMobileOpen(true)}>
              <MenuIcon />
            </IconButton>
          )}
          <Typography variant="h6" sx={{ fontWeight: 700 }}>
            {page === "users" ? t.users : t.browsers}
          </Typography>
          {page === "browsers" && (
            <Typography variant="body2" color="text.secondary">
              {profiles ? t.summary(profiles.length, running) : "…"}
            </Typography>
          )}
          <Box sx={{ flex: 1 }} />
          {page === "browsers" && (
            <>
              <TextField
                size="small"
                placeholder={t.searchPlaceholder}
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                sx={{ width: { xs: 150, sm: 300 } }}
                slotProps={{
                  input: {
                    startAdornment: (
                      <InputAdornment position="start">
                        <Search fontSize="small" />
                      </InputAdornment>
                    ),
                  },
                }}
              />
              <ToggleButtonGroup
                size="small"
                exclusive
                value={view}
                onChange={(_, value) => value && setView(value)}
              >
                <ToggleButton value="grid" aria-label={t.gridView}>
                  <GridView fontSize="small" />
                </ToggleButton>
                <ToggleButton value="list" aria-label={t.listView}>
                  <ViewList fontSize="small" />
                </ToggleButton>
              </ToggleButtonGroup>
              <Tooltip title={t.refresh}>
                <IconButton onClick={() => void refresh()}>
                  <Refresh />
                </IconButton>
              </Tooltip>
              {canOperate && (
                <>
                  <Button
                    variant="outlined"
                    startIcon={<PlayArrow />}
                    sx={{ display: { xs: "none", md: "inline-flex" } }}
                    onClick={() => api.batch("start").then(refresh)}
                  >
                    {t.startAll}
                  </Button>
                  <Button
                    variant="outlined"
                    startIcon={<StopCircle />}
                    sx={{ display: { xs: "none", md: "inline-flex" } }}
                    onClick={() => api.batch("stop").then(refresh)}
                  >
                    {t.stopAll}
                  </Button>
                  <Button
                    variant="contained"
                    startIcon={<Add />}
                    onClick={() => setCreating(true)}
                  >
                    {t.newBrowser}
                  </Button>
                </>
              )}
            </>
          )}
        </Toolbar>
      </AppBar>

      <Drawer
        variant={isMobile ? "temporary" : "permanent"}
        open={isMobile ? mobileOpen : true}
        onClose={() => setMobileOpen(false)}
        sx={{
          width: drawerWidth,
          flexShrink: 0,
          "& .MuiDrawer-paper": {
            width: drawerWidth,
            boxSizing: "border-box",
            bgcolor: "background.paper",
          },
        }}
      >
        {nav}
      </Drawer>

      <Box component="main" sx={{ flex: 1, minWidth: 0, p: { xs: 2, sm: 4 }, maxWidth: 1680, mx: "auto", width: "100%" }}>
        <Toolbar sx={{ mb: 1 }} />
        {page === "browsers" && profiles !== null && (
          <Box sx={{ display: "flex", gap: 1, mb: 3, flexWrap: "wrap", alignItems: "center" }}>
            {[
              ["all", t.all, profiles.length],
              ["automation", t.aiWorking, profiles.filter((p) => p.controller === "automation").length],
              ["idle", t.idle, profiles.filter((p) => p.running && p.controller !== "automation").length],
              ["stopped", t.stopped, profiles.filter((p) => !p.running).length],
            ].map(([value, label, count]) => (
              <Chip
                key={value as string}
                label={`${label} ${count}`}
                color={statusFilter === value ? "primary" : "default"}
                variant={statusFilter === value ? "filled" : "outlined"}
                onClick={() => setStatusFilter(value as string)}
              />
            ))}
          </Box>
        )}
        {page === "users" && isAdmin ? (
          <Suspense fallback={<LinearProgress />}><UsersPage profiles={profiles ?? []} toast={toast} /></Suspense>
        ) : profiles === null ? (
          <Box sx={{ display: "grid", gap: 2, gridTemplateColumns: "repeat(auto-fill,minmax(320px,1fr))" }}>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} variant="rounded" height={320} />
            ))}
          </Box>
        ) : visible.length === 0 ? (
          <Paper sx={{ p: 6, textAlign: "center" }}>
            <Monitor sx={{ fontSize: 56, color: "primary.main", opacity: 0.6 }} />
            <Typography variant="h6" sx={{ mt: 2 }}>
              {t.emptyTitle}
            </Typography>
            <Typography color="text.secondary" sx={{ mt: 1, mb: 3 }}>
              {t.emptyBody}
            </Typography>
            {canOperate && (
              <Button variant="contained" startIcon={<Add />} onClick={() => setCreating(true)}>
                {t.createFirst}
              </Button>
            )}
            <Typography variant="caption" color="text.secondary" sx={{ mt: 2, display: "block" }}>
              {t.emptyHint}
            </Typography>
          </Paper>
        ) : view === "grid" ? (
          <Box
            sx={{
              display: "grid",
              gap: 3,
              gridTemplateColumns: {
                xs: "1fr",
                sm: "repeat(auto-fill,minmax(380px,1fr))",
                xl: "repeat(auto-fill,minmax(420px,1fr))",
              },
            }}
          >
            {visible.map((profile) => (
              <ProfileCard
                key={profile.id}
                profile={profile}
                canOperate={canOperate}
                toast={toast}
                onChanged={refresh}
                onSelect={() => setSelected(profile)}
              />
            ))}
          </Box>
        ) : (
          <Paper sx={{ overflow: "hidden" }}>
            <Table>
              <TableHead>
                <TableRow>
                  <TableCell>{t.browsers}</TableCell>
                  <TableCell sx={{ display: { xs: "none", md: "table-cell" } }}>
                    {t.detailTimezone}
                  </TableCell>
                  <TableCell>{t.actions}</TableCell>
                  <TableCell align="right" />
                </TableRow>
              </TableHead>
              <TableBody>
                {visible.map((profile) => (
                  <ProfileRow
                    key={profile.id}
                    profile={profile}
                    canOperate={canOperate}
                    toast={toast}
                    onChanged={refresh}
                    onSelect={() => setSelected(profile)}
                  />
                ))}
              </TableBody>
            </Table>
          </Paper>
        )}
      </Box>

      {canOperate && page === "browsers" && isMobile && (
        <Fab
          color="primary"
          aria-label={t.newBrowser}
          onClick={() => setCreating(true)}
          sx={{ position: "fixed", right: 20, bottom: 20 }}
        >
          <Add />
        </Fab>
      )}

      {selected && (
        <Suspense fallback={null}>
        <DetailDrawer
          profile={profiles?.find((p) => p.id === selected.id) ?? selected}
          canOperate={canOperate}
          toast={toast}
          onChanged={refresh}
          onClose={() => setSelected(null)}
        />
        </Suspense>
      )}

      <Suspense fallback={null}>
      <CreateDialog
        open={creating}
        toast={toast}
        onClose={() => setCreating(false)}
        onCreated={async () => {
          setCreating(false);
          await refresh();
        }}
      />
      </Suspense>

      <Dialog open={helping} onClose={() => setHelping(false)} fullWidth maxWidth="sm">
        <DialogTitle>{t.helpTitle}</DialogTitle>
        <DialogContent>
          <List dense>
            {t.helpBody.map((line, index) => (
              <ListItem key={index} alignItems="flex-start">
                <ListItemText primary={`${index + 1}. ${line}`} />
              </ListItem>
            ))}
          </List>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setHelping(false)}>{t.close}</Button>
        </DialogActions>
      </Dialog>

      <ToastBar toast={toast} />
    </Box>
  );
}

