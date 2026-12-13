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
  Alert,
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

export function useToast() {
  const [toast, setToast] = useState<{ message: string; severity: "success" | "error" | "info" } | null>(null);
  return {
    toast,
    show: (message: string, severity: "success" | "error" | "info" = "success") =>
      setToast({ message, severity }),
    close: () => setToast(null),
  };
}
export type Toast = ReturnType<typeof useToast>;


export function ToastBar({ toast }: { toast: Toast }) {
  return (
    <Snackbar
      open={toast.toast !== null}
      autoHideDuration={4000}
      onClose={toast.close}
      anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
    >
      <Alert
        severity={toast.toast?.severity ?? "info"}
        onClose={toast.close}
        variant="filled"
        sx={{ width: "100%" }}
      >
        {toast.toast?.message}
      </Alert>
    </Snackbar>
  );
}

export function statusChip(profile: Profile, t: ReturnType<typeof useT>["t"]) {
  if (!profile.running) return { label: t.stopped, color: "default" as const };
  if (profile.controller === "automation")
    return { label: t.aiWorking, color: "success" as const };
  if (profile.controller === "human")
    return { label: t.humanControl, color: "warning" as const };
  return { label: t.idle, color: "info" as const };
}


const activeLeaseHeartbeats = new Map<string, number>();

export function useTakeover(profile: Profile, toast: Toast, onChanged: () => Promise<void>) {
  const { t } = useT();
  return async (mode: "watch" | "control") => {
    try {
      const data = await api.takeoverUrl(profile.id, mode);
      const popup = window.open(data.url, "_blank");
      if (mode === "control") {
        const existing = activeLeaseHeartbeats.get(profile.id);
        if (existing !== undefined) window.clearInterval(existing);
        const timer = window.setInterval(() => {
          if (popup && popup.closed) {
            window.clearInterval(timer);
            activeLeaseHeartbeats.delete(profile.id);
            return;
          }
          api.lease(profile.id, "heartbeat").catch(() => {
            window.clearInterval(timer);
            activeLeaseHeartbeats.delete(profile.id);
          });
        }, 2 * 60 * 1000);
        activeLeaseHeartbeats.set(profile.id, timer);
        toast.show(t.takeoverToast, "info");
        await onChanged();
      }
    } catch (err) {
      toast.show(err instanceof Error ? err.message : t.actionFailed, "error");
    }
  };
}

