"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ArrowDownUp,
  Check,
  ChevronRight,
  Clock,
  Download,
  EyeOff,
  FolderInput,
  FolderOpen,
  HardDrive,
  Image as ImageIcon,
  LayoutGrid,
  List,
  Menu,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Upload,
  UploadCloud,
  X,
} from "lucide-react";
import { Sidebar } from "@/components/Sidebar";
import { FileIcon } from "@/components/FileIcon";
import { FilePreviewDrawer } from "@/components/FilePreviewDrawer";
import {
  AiAssistantPanel,
  type AiChatTurn,
} from "@/components/AiAssistantPanel";
import { AiSettingsModal } from "@/components/AiSettingsModal";
import { AdminUsersModal } from "@/components/AdminUsersModal";
import { PhotosPickerView } from "@/components/PhotosPickerView";
import {
  TaskProgressTray,
  type ProgressTask,
} from "@/components/TaskProgressTray";
import {
  MoveModal,
  NewFolderModal,
  OAuthSetupModal,
  RenameModal,
} from "@/components/ActionModals";
import { extractClipboardImageFiles } from "@/lib/clipboard-image";
import {
  canDropIntoFolder,
  computeRangeSelection,
  DRIVE_ITEMS_DND_MIME,
  getEffectiveDragIds,
  hasExternalFileDrag,
  hasInternalDriveDrag,
  parseDraggedIds,
  serializeDraggedIds,
} from "@/lib/drag-drop";
import { formatBytes, formatRelativeDate, getFileKindLabel } from "@/lib/format";
import type {
  BreadcrumbItem,
  DriveItem,
  DriveSessionInfo,
  DriveView,
  SortDirection,
  SortField,
  StorageQuota,
} from "@/types/drive";

interface ToastMessage {
  id: number;
  text: string;
  tone?: "default" | "error";
}

type TypeFilter = "all" | "folder" | "image" | "doc" | "video" | "archive";
type RightPaneMode = "none" | "ai" | "preview";

const VIEW_TITLES: Record<DriveView, string> = {
  "my-drive": "Drive của tôi",
  recent: "Tệp gần đây",
  starred: "Có gắn sao",
  photos: "Google Photos",
  trash: "Thùng rác",
};

const TYPE_FILTERS: Array<{
  id: TypeFilter;
  label: string;
  match: (item: DriveItem) => boolean;
}> = [
  { id: "all", label: "Tất cả", match: () => true },
  { id: "folder", label: "Thư mục", match: (i) => i.isFolder },
  {
    id: "image",
    label: "Hình ảnh",
    match: (i) => !i.isFolder && i.mimeType.startsWith("image/"),
  },
  {
    id: "doc",
    label: "Tài liệu & PDF",
    match: (i) =>
      !i.isFolder &&
      (i.mimeType === "application/pdf" ||
        i.mimeType.startsWith("text/") ||
        i.mimeType.includes("document") ||
        i.mimeType.includes("spreadsheet") ||
        i.mimeType.includes("presentation") ||
        /\.(pdf|docx?|xlsx?|pptx?|md|txt)$/i.test(i.name)),
  },
  {
    id: "video",
    label: "Video",
    match: (i) => !i.isFolder && i.mimeType.startsWith("video/"),
  },
  {
    id: "archive",
    label: "Nén & Mã nguồn",
    match: (i) =>
      !i.isFolder &&
      (/\.(zip|rar|7z|tar|gz|json|ts|tsx|js|py|html|css)$/i.test(i.name) ||
        i.mimeType.includes("zip") ||
        i.mimeType.includes("rar") ||
        i.mimeType.includes("json")),
  },
];

const SAFE_MODE_EVENT = "driveflow-safe-mode-change";

function subscribeSafeMode(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(SAFE_MODE_EVENT, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(SAFE_MODE_EVENT, callback);
  };
}

function getSafeModeSnapshot(): boolean {
  try {
    return window.localStorage.getItem("driveflow_safe_mode") === "1";
  } catch {
    return false;
  }
}

export function DriveWorkspace() {
  const [session, setSession] = useState<DriveSessionInfo | null>(null);
  const [activeView, setActiveView] = useState<DriveView>("my-drive");
  const [folderId, setFolderId] = useState<string>("root");
  const [items, setItems] = useState<DriveItem[]>([]);
  const [breadcrumbs, setBreadcrumbs] = useState<BreadcrumbItem[]>([
    { id: "root", name: "Drive của tôi" },
  ]);
  const [quota, setQuota] = useState<StorageQuota | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [uploading, setUploading] = useState<boolean>(false);

  const [layoutMode, setLayoutMode] = useState<"grid" | "list">("grid");
  const safeMode = useSyncExternalStore(
    subscribeSafeMode,
    getSafeModeSnapshot,
    () => false
  );
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [sortBy, setSortBy] = useState<SortField>("modifiedTime");
  const [sortDir, setSortDir] = useState<SortDirection>("desc");

  // Unified Right Dock Panel: either closed, AI Assistant chat, or File Preview
  const [rightPane, setRightPane] = useState<RightPaneMode>("none");
  const [selectedItem, setSelectedItem] = useState<DriveItem | null>(null);
  const [openedFromAi, setOpenedFromAi] = useState<boolean>(false);
  const [aiTurns, setAiTurns] = useState<AiChatTurn[]>([]);
  const [aiMessageCount, setAiMessageCount] = useState<number>(0);
  const [aiExternalQuery, setAiExternalQuery] = useState<{
    id: number;
    text: string;
  } | null>(null);
  const [aiAttachedFiles, setAiAttachedFiles] = useState<{
    id: number;
    files: DriveItem[];
  } | null>(null);

  // Multi-select & internal Drag-and-Drop state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const lastSelectedIdRef = useRef<string | null>(null);
  const [draggingItemIds, setDraggingItemIds] = useState<string[]>([]);
  const [dropTargetFolderId, setDropTargetFolderId] = useState<string | null>(null);
  const [aiBtnDropHover, setAiBtnDropHover] = useState(false);

  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  // Modals (only for true interruptions: forms & settings)
  const [aiSettingsOpen, setAiSettingsOpen] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<DriveItem | null>(null);
  const [moveTarget, setMoveTarget] = useState<DriveItem | null>(null);
  const [allFolders, setAllFolders] = useState<DriveItem[]>([]);
  const [oauthSetupOpen, setOauthSetupOpen] = useState(false);
  const [adminModalOpen, setAdminModalOpen] = useState(false);

  // Drag & drop upload
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Toasts & Task Progress Bars
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [tasks, setTasks] = useState<ProgressTask[]>([]);
  const [listLoadProgress, setListLoadProgress] = useState<number | null>(null);

  const pushToast = useCallback(
    (text: string, tone: "default" | "error" = "default") => {
      const id = Date.now() + Math.random();
      setToasts((prev) => [...prev.slice(-2), { id, text, tone }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3200);
    },
    []
  );

  const dismissTask = useCallback((id: string) => {
    setTasks((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const startTask = useCallback(
    (label: string, detail?: string, initialProgress = 12): string => {
      const id = `task-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setTasks((prev) => [
        ...prev.slice(-3),
        { id, label, detail, progress: initialProgress, status: "running" },
      ]);
      return id;
    },
    []
  );

  const updateTask = useCallback(
    (id: string, patch: Partial<Omit<ProgressTask, "id">>) => {
      setTasks((prev) =>
        prev.map((t) => (t.id === id ? { ...t, ...patch } : t))
      );
    },
    []
  );

  const finishTask = useCallback((id: string, detail?: string) => {
    setTasks((prev) =>
      prev.map((t) =>
        t.id === id
          ? { ...t, progress: 100, status: "done", detail: detail ?? t.detail }
          : t
      )
    );
    setTimeout(() => {
      setTasks((prev) => prev.filter((t) => t.id !== id));
    }, 2600);
  }, []);

  const failTask = useCallback((id: string, detail?: string) => {
    setTasks((prev) =>
      prev.map((t) =>
        t.id === id
          ? { ...t, status: "error", detail: detail ?? t.detail }
          : t
      )
    );
    setTimeout(() => {
      setTasks((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const fetchFiles = useCallback(async () => {
    if (activeView === "photos") return;
    setLoading(true);
    setListLoadProgress(20);
    const tick = setInterval(() => {
      setListLoadProgress((prev) =>
        prev !== null && prev < 85 ? Math.min(85, prev + 14) : prev
      );
    }, 180);
    try {
      const params = new URLSearchParams({
        view: activeView,
        folderId,
        sortBy,
        sortDir,
      });
      if (searchQuery.trim()) {
        params.set("q", searchQuery.trim());
      }
      const res = await fetch(`/api/drive/files?${params.toString()}`);
      if (res.status === 401) {
        window.location.assign("/login?authError=session_expired");
        return;
      }
      if (!res.ok) throw new Error("fetch_failed");
      setListLoadProgress(92);
      const data = await res.json();
      setItems(data.items || []);
      setBreadcrumbs(data.breadcrumbs || [{ id: "root", name: "Drive của tôi" }]);
      setQuota(data.quota || null);
      setSelectedItem((prev) => {
        if (!prev) return null;
        return (data.items || []).find((i: DriveItem) => i.id === prev.id) || prev;
      });
      setListLoadProgress(100);
    } catch {
      pushToast("Không thể tải danh sách tệp.", "error");
    } finally {
      clearInterval(tick);
      setLoading(false);
      setTimeout(() => setListLoadProgress(null), 320);
    }
  }, [activeView, folderId, sortBy, sortDir, searchQuery, pushToast]);

  useEffect(() => {
    let active = true;
    fetch("/api/auth/session")
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        const sess = data as DriveSessionInfo;
        setSession(sess);

        if (sess.authenticated) {
          // Hydrate per-account preferences & AI chat history from Supabase
          fetch("/api/account/preferences")
            .then((r) => (r.ok ? r.json() : null))
            .then((prefs) => {
              if (!active || !prefs?.persisted) return;
              if (typeof prefs.safeMode === "boolean") {
                try {
                  window.localStorage.setItem(
                    "driveflow_safe_mode",
                    prefs.safeMode ? "1" : "0"
                  );
                } catch {
                  // Ignore
                }
                window.dispatchEvent(new Event(SAFE_MODE_EVENT));
              }
              if (prefs.layoutMode === "grid" || prefs.layoutMode === "list") {
                setLayoutMode(prefs.layoutMode);
              }
            })
            .catch(() => {});

          fetch("/api/account/ai-history")
            .then((r) => (r.ok ? r.json() : null))
            .then((hist) => {
              if (!active || !hist?.persisted || !Array.isArray(hist.turns))
                return;
              setAiTurns(
                hist.turns.map(
                  (t: {
                    id: string;
                    query: string;
                    response: AiChatTurn["response"];
                  }) => ({
                    id: t.id,
                    query: t.query,
                    response: t.response,
                  })
                )
              );
            })
            .catch(() => {});
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  function handleChangeLayoutMode(next: "grid" | "list") {
    setLayoutMode(next);
    if (session?.authenticated) {
      fetch("/api/account/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ layoutMode: next }),
      }).catch(() => {});
    }
  }

  async function handleClearAiHistory() {
    const taskId = startTask(
      "Xóa lịch sử hội thoại AI",
      "Đang xóa dữ liệu hội thoại...",
      30
    );
    try {
      if (session?.authenticated) {
        const res = await fetch("/api/account/ai-history", {
          method: "DELETE",
        });
        if (!res.ok) {
          failTask(taskId, "Không thể xóa lịch sử hội thoại.");
          return;
        }
      }
      setAiTurns([]);
      setAiMessageCount(0);
      finishTask(taskId, "Đã xóa toàn bộ lịch sử hội thoại");
    } catch {
      failTask(taskId, "Lỗi kết nối khi xóa lịch sử hội thoại.");
    }
  }

  function handleToggleSafeMode() {
    const next = !safeMode;
    try {
      window.localStorage.setItem("driveflow_safe_mode", next ? "1" : "0");
    } catch {
      // Ignore storage errors
    }
    window.dispatchEvent(new Event(SAFE_MODE_EVENT));
    if (session?.authenticated) {
      fetch("/api/account/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ safeMode: next }),
      }).catch(() => {});
    }
    pushToast(
      next
        ? "Đã bật Safe Mode — ẩn toàn bộ ảnh thu nhỏ và xem trước"
        : "Đã tắt Safe Mode — hiện lại bản xem trước"
    );
  }

  useEffect(() => {
    const timer = setTimeout(
      () => {
        fetchFiles();
      },
      searchQuery ? 200 : 0
    );
    return () => clearTimeout(timer);
  }, [fetchFiles, searchQuery]);

  // Global keyboard shortcut: Cmd/Ctrl + K focuses unified search bar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Global clipboard paste (Ctrl/Cmd+V): upload pasted images/GIFs directly to the open Drive folder
  useEffect(() => {
    const canUpload = session?.user?.role === "admin";
    if (!canUpload) return;
    const onPaste = (e: ClipboardEvent) => {
      if (activeView === "trash" || activeView === "photos") return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const images = extractClipboardImageFiles(e.clipboardData);
      if (images.length === 0) return;
      e.preventDefault();
      void handleUploadFiles(images);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.user?.role, activeView, folderId]);

  // Close item dropdown on outside click
  useEffect(() => {
    if (!openMenuId) return;
    const close = () => setOpenMenuId(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [openMenuId]);

  const filteredItems = useMemo(() => {
    const def = TYPE_FILTERS.find((f) => f.id === typeFilter);
    if (!def || typeFilter === "all") return items;
    return items.filter(def.match);
  }, [items, typeFilter]);

  const filterCounts = useMemo(() => {
    const counts: Record<TypeFilter, number> = {
      all: items.length,
      folder: 0,
      image: 0,
      doc: 0,
      video: 0,
      archive: 0,
    };
    for (const item of items) {
      for (const f of TYPE_FILTERS) {
        if (f.id !== "all" && f.match(item)) counts[f.id]++;
      }
    }
    return counts;
  }, [items]);

  function handleSelectView(view: DriveView) {
    setActiveView(view);
    setFolderId("root");
    setSearchQuery("");
    setTypeFilter("all");
    setSelectedIds(new Set());
    lastSelectedIdRef.current = null;
    if (rightPane === "preview") {
      setRightPane("none");
      setSelectedItem(null);
    }
    setMobileSidebarOpen(false);
  }

  function handleOpenFolder(id: string) {
    setActiveView("my-drive");
    setFolderId(id);
    setSearchQuery("");
    setTypeFilter("all");
    setSelectedIds(new Set());
    lastSelectedIdRef.current = null;
    if (rightPane === "preview") {
      setRightPane("none");
      setSelectedItem(null);
    }
  }

  function handleSelectFile(item: DriveItem, fromAi = false) {
    if (item.isFolder) {
      handleOpenFolder(item.id);
      return;
    }
    setSelectedItem(item);
    setOpenedFromAi(fromAi);
    setRightPane("preview");
  }

  function handleAskAiFromTopBar(e?: React.FormEvent) {
    if (e) e.preventDefault();
    const q = searchQuery.trim();
    setRightPane("ai");
    if (q) {
      setAiExternalQuery({ id: Date.now(), text: q });
    }
  }

  async function handleUploadFiles(
    fileList: FileList | File[]
  ): Promise<DriveItem[]> {
    const files = Array.from(fileList);
    if (files.length === 0) return [];

    const totalSize = files.reduce((acc, f) => acc + f.size, 0);
    const label =
      files.length === 1
        ? `Tải lên "${files[0].name}"`
        : `Tải lên ${files.length} tệp`;
    const taskId = startTask(
      label,
      `0 / ${formatBytes(totalSize)}`,
      2
    );

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append("parentId", activeView === "my-drive" ? folderId : "root");
      files.forEach((f) => formData.append("files", f));

      const uploadRes = await new Promise<{
        items: DriveItem[];
        autoSyncScheduled?: boolean;
      }>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/api/drive/files");

        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            const pct = Math.min(95, Math.round((ev.loaded / ev.total) * 95));
            updateTask(taskId, {
              progress: pct,
              detail: `${formatBytes(ev.loaded)} / ${formatBytes(ev.total)}`,
            });
          }
        };

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            try {
              const parsed = JSON.parse(xhr.responseText || "{}") as {
                items?: DriveItem[];
                autoSyncScheduled?: boolean;
              };
              resolve({
                items: Array.isArray(parsed.items) ? parsed.items : [],
                autoSyncScheduled: Boolean(parsed.autoSyncScheduled),
              });
            } catch {
              resolve({ items: [] });
            }
          } else {
            reject(new Error("upload_failed"));
          }
        };
        xhr.onerror = () => reject(new Error("upload_network_error"));
        xhr.send(formData);
      });

      updateTask(taskId, {
        progress: 98,
        detail: "Đang cập nhật danh sách Drive...",
      });
      await fetchFiles();
      const syncSuffix = uploadRes.autoSyncScheduled
        ? " · Đang tự động đồng bộ AI"
        : "";
      finishTask(
        taskId,
        (files.length === 1
          ? `Đã tải lên "${files[0].name}"`
          : `Đã tải lên ${files.length} tệp`) + syncSuffix
      );
      return uploadRes.items;
    } catch {
      failTask(taskId, "Lỗi khi tải tệp lên.");
      return [];
    } finally {
      setUploading(false);
    }
  }

  async function handleCreateFolder(name: string) {
    const taskId = startTask(`Tạo thư mục "${name}"`, "Đang khởi tạo...", 25);
    try {
      const res = await fetch("/api/drive/files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          parentId: activeView === "my-drive" ? folderId : "root",
        }),
      });
      if (!res.ok) {
        failTask(taskId, "Không thể tạo thư mục.");
        return;
      }
      updateTask(taskId, { progress: 75, detail: "Đang làm mới thư mục..." });
      await fetchFiles();
      finishTask(taskId, "Hoàn tất");
    } catch {
      failTask(taskId, "Lỗi kết nối khi tạo thư mục.");
    }
  }

  async function handleRename(id: string, newName: string) {
    const taskId = startTask(`Đổi tên thành "${newName}"`, "Đang lưu...", 30);
    try {
      const res = await fetch(`/api/drive/files/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newName }),
      });
      if (!res.ok) {
        failTask(taskId, "Không thể đổi tên mục này.");
        return;
      }
      updateTask(taskId, { progress: 80, detail: "Đang cập nhật..." });
      await fetchFiles();
      finishTask(taskId, "Đã đổi tên thành công");
    } catch {
      failTask(taskId, "Lỗi kết nối khi đổi tên.");
    }
  }

  async function openMoveModal(item: DriveItem) {
    setMoveTarget(item);
    try {
      const res = await fetch("/api/drive/folders");
      if (res.ok) {
        const data = await res.json();
        setAllFolders(data.folders || []);
      }
    } catch {
      setAllFolders([]);
    }
  }

  async function handleMove(id: string, targetFolderId: string) {
    const taskId = startTask("Di chuyển tệp", "Đang cập nhật vị trí...", 30);
    try {
      const res = await fetch(`/api/drive/files/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetFolderId }),
      });
      if (!res.ok) {
        failTask(taskId, "Không thể di chuyển mục này.");
        return;
      }
      updateTask(taskId, { progress: 80, detail: "Đang làm mới..." });
      await fetchFiles();
      finishTask(taskId, "Đã di chuyển thành công");
    } catch {
      failTask(taskId, "Lỗi kết nối khi di chuyển.");
    }
  }

  async function handleToggleStar(item: DriveItem) {
    const taskId = startTask(
      item.starred ? `Bỏ gắn sao "${item.name}"` : `Gắn sao "${item.name}"`,
      "Đang cập nhật...",
      35
    );
    try {
      const res = await fetch(`/api/drive/files/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ starred: !item.starred }),
      });
      if (!res.ok) {
        failTask(taskId, "Không thể cập nhật trạng thái sao.");
        return;
      }
      updateTask(taskId, { progress: 85 });
      await fetchFiles();
      finishTask(
        taskId,
        item.starred ? "Đã bỏ gắn sao" : "Đã thêm vào Có gắn sao"
      );
    } catch {
      failTask(taskId, "Lỗi kết nối.");
    }
  }

  async function handleTrash(item: DriveItem) {
    const taskId = startTask(
      `Chuyển "${item.name}" vào thùng rác`,
      "Đang xử lý...",
      30
    );
    try {
      const res = await fetch(`/api/drive/files/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trashed: true }),
      });
      if (!res.ok) {
        failTask(taskId, "Không thể chuyển vào thùng rác.");
        return;
      }
      if (selectedItem?.id === item.id) {
        setSelectedItem(null);
        setRightPane(openedFromAi ? "ai" : "none");
      }
      updateTask(taskId, { progress: 80 });
      await fetchFiles();
      finishTask(taskId, "Đã chuyển vào thùng rác");
    } catch {
      failTask(taskId, "Lỗi kết nối.");
    }
  }

  async function handleRestore(item: DriveItem) {
    const taskId = startTask(`Khôi phục "${item.name}"`, "Đang xử lý...", 30);
    try {
      const res = await fetch(`/api/drive/files/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trashed: false }),
      });
      if (!res.ok) {
        failTask(taskId, "Không thể khôi phục tệp.");
        return;
      }
      updateTask(taskId, { progress: 80 });
      await fetchFiles();
      finishTask(taskId, "Đã khôi phục thành công");
    } catch {
      failTask(taskId, "Lỗi kết nối.");
    }
  }

  async function handleDeletePermanent(item: DriveItem) {
    const taskId = startTask(
      `Xóa vĩnh viễn "${item.name}"`,
      "Đang xóa khỏi Google Drive...",
      30
    );
    try {
      const res = await fetch(`/api/drive/files/${item.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        failTask(taskId, "Không thể xóa vĩnh viễn tệp.");
        return;
      }
      if (selectedItem?.id === item.id) {
        setSelectedItem(null);
        setRightPane("none");
      }
      updateTask(taskId, { progress: 80 });
      await fetchFiles();
      finishTask(taskId, "Đã xóa vĩnh viễn");
    } catch {
      failTask(taskId, "Lỗi kết nối.");
    }
  }

  async function handleDownload(item: DriveItem) {
    if (item.isFolder) return;
    const taskId = startTask(
      `Tải xuống "${item.name}"`,
      item.size > 0 ? `0 / ${formatBytes(item.size)}` : "Đang kết nối...",
      5
    );
    try {
      const res = await fetch(`/api/drive/files/${item.id}/download`);
      if (!res.ok) throw new Error("download_failed");

      const headerLen = Number(res.headers.get("content-length") || 0);
      const total = headerLen > 0 ? headerLen : item.size;
      const reader = res.body?.getReader();

      let blob: Blob;
      if (reader) {
        const chunks: Uint8Array[] = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            received += value.length;
            const pct =
              total > 0
                ? Math.min(99, Math.round((received / total) * 100))
                : Math.min(92, 15 + Math.round(received / 250_000));
            updateTask(taskId, {
              progress: pct,
              detail:
                total > 0
                  ? `${formatBytes(received)} / ${formatBytes(total)}`
                  : `Đã tải ${formatBytes(received)}`,
            });
          }
        }
        blob = new Blob(chunks as BlobPart[], {
          type: res.headers.get("content-type") || item.mimeType || "application/octet-stream",
        });
      } else {
        updateTask(taskId, { progress: 70 });
        blob = await res.blob();
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = item.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);

      finishTask(taskId, "Tải xuống hoàn tất");
    } catch {
      failTask(taskId, "Không thể tải xuống tệp.");
    }
  }

  function handleConnectGoogle() {
    if (session?.oauthConfigured) {
      window.location.href = "/api/auth/google";
    } else {
      setOauthSetupOpen(true);
    }
  }

  async function handleDisconnectGoogle() {
    await fetch("/api/auth/logout", { method: "POST" });
    window.location.assign("/login");
  }

  function handleAiSelectMatch(match: DriveItem) {
    handleSelectFile(match, true);
  }

  function toggleSort(field: SortField) {
    if (sortBy === field) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(field);
      setSortDir(field === "name" ? "asc" : "desc");
    }
  }

  // Clear multi-select when pressing Escape
  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && selectedIds.size > 0) {
        setSelectedIds(new Set());
        lastSelectedIdRef.current = null;
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedIds.size]);

  const orderedVisibleIds = useMemo(
    () => [
      ...filteredItems.filter((i) => i.isFolder).map((i) => i.id),
      ...filteredItems.filter((i) => !i.isFolder).map((i) => i.id),
    ],
    [filteredItems]
  );

  function toggleSelectItem(id: string, shiftKey = false) {
    if (shiftKey && lastSelectedIdRef.current) {
      const range = computeRangeSelection(
        orderedVisibleIds,
        lastSelectedIdRef.current,
        id
      );
      setSelectedIds((prev) => {
        const next = new Set(prev);
        for (const rId of range) next.add(rId);
        return next;
      });
      return;
    }
    lastSelectedIdRef.current = id;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleItemInteractiveClick(
    item: DriveItem,
    e: React.MouseEvent,
    onDefaultOpen: () => void
  ) {
    if (e.metaKey || e.ctrlKey || e.shiftKey) {
      e.preventDefault();
      toggleSelectItem(item.id, e.shiftKey);
      return;
    }
    onDefaultOpen();
  }

  async function handleBulkMove(
    ids: string[],
    targetFolderId: string,
    targetLabel?: string
  ) {
    const validIds = ids.filter((id) =>
      canDropIntoFolder([id], targetFolderId, folderId)
    );
    if (validIds.length === 0) return;

    const taskId = startTask(
      `Di chuyển ${validIds.length} mục`,
      targetLabel ? `Đang chuyển vào "${targetLabel}"...` : "Đang cập nhật vị trí...",
      20
    );
    try {
      let moved = 0;
      for (const id of validIds) {
        const res = await fetch(`/api/drive/files/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetFolderId }),
        });
        if (res.ok) moved++;
        updateTask(taskId, {
          progress: Math.round(20 + (moved / validIds.length) * 75),
        });
      }
      if (moved === 0) throw new Error("Không thể di chuyển tệp.");
      finishTask(taskId, `Đã di chuyển ${moved} mục`);
      pushToast(
        targetLabel
          ? `Đã di chuyển ${moved} mục vào "${targetLabel}"`
          : `Đã di chuyển ${moved} mục`
      );
      setSelectedIds(new Set());
      fetchFiles();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Di chuyển thất bại";
      failTask(taskId, msg);
      pushToast(msg, "error");
    }
  }

  async function handleBulkStar(ids: string[]) {
    const validIds = ids.filter((id) => {
      const item = items.find((i) => i.id === id);
      return !item || !item.trashed;
    });
    if (validIds.length === 0) return;

    const taskId = startTask(`Gắn sao ${validIds.length} mục`, "Đang cập nhật...", 25);
    try {
      let updated = 0;
      await Promise.all(
        validIds.map(async (id) => {
          const res = await fetch(`/api/drive/files/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ starred: true }),
          });
          if (res.ok) updated++;
        })
      );
      if (updated === 0) throw new Error("Không thể gắn sao.");
      finishTask(taskId, `Đã gắn sao ${updated} mục`);
      pushToast(`Đã gắn sao ${updated} mục`);
      setSelectedIds(new Set());
      fetchFiles();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Gắn sao thất bại";
      failTask(taskId, msg);
      pushToast(msg, "error");
    }
  }

  async function handleBulkTrash(ids: string[]) {
    const validIds = ids.filter((id) => {
      const item = items.find((i) => i.id === id);
      return !item || !item.trashed;
    });
    if (validIds.length === 0) return;

    const taskId = startTask(
      `Chuyển ${validIds.length} mục vào thùng rác`,
      "Đang xử lý...",
      25
    );
    try {
      let trashed = 0;
      await Promise.all(
        validIds.map(async (id) => {
          const res = await fetch(`/api/drive/files/${id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ trashed: true }),
          });
          if (res.ok) trashed++;
        })
      );
      if (trashed === 0) throw new Error("Không thể chuyển vào thùng rác.");
      finishTask(taskId, `Đã chuyển ${trashed} mục vào thùng rác`);
      pushToast(`Đã chuyển ${trashed} mục vào thùng rác`);
      if (selectedItem && validIds.includes(selectedItem.id)) {
        setSelectedItem(null);
        setRightPane("none");
      }
      setSelectedIds(new Set());
      fetchFiles();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Xóa thất bại";
      failTask(taskId, msg);
      pushToast(msg, "error");
    }
  }

  function handleAttachItemsToAi(ids: string[]) {
    const matched = items.filter((i) => ids.includes(i.id) && !i.isFolder);
    if (matched.length === 0) {
      pushToast("Chỉ có thể kéo thả tệp (không phải thư mục) vào Trợ lý AI.");
      return;
    }
    setRightPane("ai");
    setAiAttachedFiles({ id: Date.now(), files: matched.slice(0, 5) });
    setSelectedIds(new Set());
    pushToast(`Đã đính kèm ${Math.min(matched.length, 5)} tệp vào Trợ lý AI`);
  }

  function handleDropToSidebarView(
    view: "my-drive" | "starred" | "trash",
    ids: string[]
  ) {
    setDraggingItemIds([]);
    setDropTargetFolderId(null);
    if (ids.length === 0) return;
    if (view === "my-drive") {
      void handleBulkMove(ids, "root", "Drive của tôi");
    } else if (view === "starred") {
      void handleBulkStar(ids);
    } else if (view === "trash") {
      void handleBulkTrash(ids);
    }
  }

  function handleItemDragStart(item: DriveItem, e: React.DragEvent) {
    const ids = getEffectiveDragIds(item.id, selectedIds);
    e.dataTransfer.setData(DRIVE_ITEMS_DND_MIME, serializeDraggedIds(ids));
    e.dataTransfer.setData("text/plain", item.name);
    e.dataTransfer.effectAllowed = "copyMove";
    setDraggingItemIds(ids);
  }

  function handleItemDragEnd() {
    setDraggingItemIds([]);
    setDropTargetFolderId(null);
    setAiBtnDropHover(false);
  }

  // External OS Drag & Drop upload handlers (ignores internal Drive item drags)
  function onDragEnter(e: React.DragEvent) {
    if (!hasExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    dragDepthRef.current++;
    setIsDraggingOver(true);
  }

  function onDragLeave(e: React.DragEvent) {
    if (!hasExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    dragDepthRef.current--;
    if (dragDepthRef.current <= 0) {
      dragDepthRef.current = 0;
      setIsDraggingOver(false);
    }
  }

  function onDrop(e: React.DragEvent) {
    if (!hasExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingOver(false);
    if (e.dataTransfer.files?.length) {
      handleUploadFiles(e.dataTransfer.files);
    }
  }

  const folders = filteredItems.filter((i) => i.isFolder);
  const files = filteredItems.filter((i) => !i.isFolder);
  const hasRightPane = rightPane !== "none";
  const driveMode = session?.mode || "demo";
  const isAdmin = session?.user?.role === "admin";

  return (
    <div
      className="relative flex h-[100dvh] w-full overflow-hidden bg-[#F7F7F5]"
      onDragEnter={onDragEnter}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {/* Hidden File Input */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files) {
            handleUploadFiles(e.target.files);
            e.target.value = "";
          }
        }}
      />

      {/* Desktop Sidebar */}
      <div className="hidden h-full md:block">
        <Sidebar
          activeView={activeView}
          onSelectView={handleSelectView}
          onTriggerUpload={() => fileInputRef.current?.click()}
          onOpenNewFolder={() => setNewFolderOpen(true)}
          onOpenAiSettings={() => setAiSettingsOpen(true)}
          onOpenAdminModal={() => setAdminModalOpen(true)}
          onConnectGoogle={handleConnectGoogle}
          onDisconnectGoogle={handleDisconnectGoogle}
          isDraggingDriveItems={draggingItemIds.length > 0}
          onDropToSidebarView={handleDropToSidebarView}
          quota={quota}
          session={session}
          uploading={uploading}
        />
      </div>

      {/* Mobile Sidebar Drawer */}
      {mobileSidebarOpen && (
        <div
          className="fixed inset-0 z-40 flex bg-black/35 md:hidden"
          onMouseDown={(e) =>
            e.target === e.currentTarget && setMobileSidebarOpen(false)
          }
        >
          <div className="h-full">
            <Sidebar
              activeView={activeView}
              onSelectView={handleSelectView}
              onTriggerUpload={() => {
                setMobileSidebarOpen(false);
                fileInputRef.current?.click();
              }}
              onOpenNewFolder={() => {
                setMobileSidebarOpen(false);
                setNewFolderOpen(true);
              }}
              onOpenAiSettings={() => {
                setMobileSidebarOpen(false);
                setAiSettingsOpen(true);
              }}
              onOpenAdminModal={() => {
                setMobileSidebarOpen(false);
                setAdminModalOpen(true);
              }}
              onConnectGoogle={() => {
                setMobileSidebarOpen(false);
                handleConnectGoogle();
              }}
              onDisconnectGoogle={handleDisconnectGoogle}
              quota={quota}
              session={session}
              uploading={uploading}
            />
          </div>
        </div>
      )}

      {/* Main Workspace Surface */}
      <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-white md:my-2 md:mr-2 md:rounded-2xl md:border md:border-[#E7E6E2]">
        {/* Top Workspace Loading Progress Bar */}
        {listLoadProgress !== null && (
          <div
            role="progressbar"
            aria-valuenow={listLoadProgress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Đang tải danh sách tệp"
            className="absolute left-0 right-0 top-0 z-30 h-[3px] bg-blue-100/70"
          >
            <div
              className="h-full bg-[#2563EB] transition-[width] duration-200"
              style={{ width: `${listLoadProgress}%` }}
            />
          </div>
        )}
        {/* Mobile-First Unified Top Header */}
        <header className="flex items-center justify-between gap-2 border-b border-[#E7E6E2] px-3 py-2.5 sm:gap-3 sm:px-6 sm:py-3">
          {/* Left: Mobile menu + Unified Smart Search Bar */}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Mở menu"
              className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[#E7E6E2] text-[#52525B] hover:bg-zinc-50 md:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>

            <form
              onSubmit={handleAskAiFromTopBar}
              className="relative flex min-w-0 flex-1 items-center rounded-xl border border-[#E7E6E2] bg-[#FAF9F7] pl-3 pr-1.5 transition-[border-color,background-color] duration-150 focus-within:border-[#2563EB] focus-within:bg-white focus-within:ring-2 focus-within:ring-blue-500/15 sm:max-w-xl"
            >
              <Search className="h-4 w-4 shrink-0 text-[#A1A1AA]" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm tệp hoặc hỏi AI..."
                className="min-w-0 flex-1 bg-transparent px-2 py-2 text-[16px] text-[#18181B] placeholder:text-[#A1A1AA] focus:outline-none sm:text-[13.5px]"
              />
              {searchQuery ? (
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setSearchQuery("")}
                    aria-label="Xóa từ khóa"
                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[#71717A] hover:bg-zinc-200/70 hover:text-[#18181B]"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="submit"
                    className="flex shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-[#2563EB] px-2.5 py-1.5 text-[12px] font-medium text-white transition-[background-color,transform] duration-150 hover:bg-[#1D4ED8] active:scale-[0.97]"
                  >
                    <Sparkles className="h-3 w-3" />
                    <span className="hidden sm:inline">Hỏi AI</span>
                  </button>
                </div>
              ) : (
                <kbd className="hidden shrink-0 rounded-md border border-[#E7E6E2] bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-[#71717A] sm:inline-block">
                  ⌘K
                </kbd>
              )}
            </form>
          </div>

          {/* Right: Safe Mode + Desktop Controls (mobile keeps header clean & single-row) */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleToggleSafeMode}
              title="Safe Mode: Ẩn toàn bộ thumbnail và bản xem trước tệp"
              aria-label="Bật tắt Safe Mode"
              className={`flex h-10 w-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl border text-[12.5px] font-medium transition-[background-color,border-color,color,transform] duration-150 active:scale-[0.97] sm:h-9 sm:w-auto sm:px-2.5 ${
                safeMode
                  ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                  : "border-[#E7E6E2] bg-white text-[#52525B] hover:bg-zinc-50 hover:text-[#18181B]"
              }`}
            >
              {safeMode ? (
                <ShieldCheck className="h-4 w-4 text-emerald-600 sm:h-3.5 sm:w-3.5" />
              ) : (
                <Shield className="h-4 w-4 text-[#71717A] sm:h-3.5 sm:w-3.5" />
              )}
              <span className="hidden sm:inline">Safe Mode</span>
            </button>

            <button
              type="button"
              onClick={() =>
                setRightPane((prev) => (prev === "ai" ? "none" : "ai"))
              }
              onDragOver={(e) => {
                if (!hasInternalDriveDrag(e.dataTransfer)) return;
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = "copy";
                if (!aiBtnDropHover) setAiBtnDropHover(true);
              }}
              onDragLeave={() => setAiBtnDropHover(false)}
              onDrop={(e) => {
                if (!hasInternalDriveDrag(e.dataTransfer)) return;
                e.preventDefault();
                e.stopPropagation();
                setAiBtnDropHover(false);
                const ids = parseDraggedIds(
                  e.dataTransfer.getData(DRIVE_ITEMS_DND_MIME)
                );
                if (ids.length > 0) handleAttachItemsToAi(ids);
              }}
              className={`hidden cursor-pointer items-center gap-1.5 rounded-xl border px-3 py-1.5 text-[13px] font-medium transition-[background-color,border-color,color,transform,box-shadow] duration-150 active:scale-[0.97] md:flex ${
                aiBtnDropHover
                  ? "border-indigo-500 bg-indigo-100 text-indigo-800 ring-2 ring-indigo-500"
                  : rightPane === "ai"
                    ? "border-indigo-300 bg-indigo-50 text-indigo-700"
                    : "border-[#E7E6E2] bg-white text-[#18181B] hover:bg-zinc-50"
              }`}
            >
              <Sparkles
                className={`h-3.5 w-3.5 ${
                  rightPane === "ai" || aiBtnDropHover
                    ? "text-indigo-600"
                    : "text-indigo-500"
                }`}
              />
              <span>{aiBtnDropHover ? "Thả để hỏi AI" : "Trợ lý AI"}</span>
              {aiMessageCount > 0 && (
                <span className="rounded-full bg-indigo-600 px-1.5 py-0.2 font-mono text-[10px] font-semibold text-white">
                  {aiMessageCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() =>
                toggleSort(
                  sortBy === "modifiedTime"
                    ? "name"
                    : sortBy === "name"
                      ? "size"
                      : "modifiedTime"
                )
              }
              className="hidden cursor-pointer items-center gap-1.5 rounded-lg border border-[#E7E6E2] bg-white px-2.5 py-1.5 text-[12.5px] font-medium text-[#52525B] transition-[background-color,color] duration-150 hover:bg-zinc-50 hover:text-[#18181B] sm:flex"
              title="Đổi tiêu chí sắp xếp"
            >
              <ArrowDownUp className="h-3.5 w-3.5" />
              <span className="hidden lg:inline">
                {sortBy === "name"
                  ? "Tên"
                  : sortBy === "size"
                    ? "Dung lượng"
                    : "Mới sửa"}
              </span>
            </button>

            <div className="hidden rounded-lg border border-[#E7E6E2] bg-[#FAF9F7] p-0.5 sm:flex">
              <button
                type="button"
                onClick={() => handleChangeLayoutMode("grid")}
                aria-label="Chế độ lưới"
                className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-[background-color,color] duration-150 ${
                  layoutMode === "grid"
                    ? "bg-white text-[#18181B] ring-1 ring-[#E7E6E2]"
                    : "text-[#71717A] hover:text-[#18181B]"
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleChangeLayoutMode("list")}
                aria-label="Chế độ danh sách"
                className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-[background-color,color] duration-150 ${
                  layoutMode === "list"
                    ? "bg-white text-[#18181B] ring-1 ring-[#E7E6E2]"
                    : "text-[#71717A] hover:text-[#18181B]"
                }`}
              >
                <List className="h-3.5 w-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={fetchFiles}
              aria-label="Làm mới"
              className="hidden h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[#E7E6E2] bg-white text-[#52525B] transition-[background-color,color] duration-150 hover:bg-zinc-50 hover:text-[#18181B] sm:flex"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>
          </div>
        </header>

        {/* Personal Google Drive connect banner for users who signed in with username/password */}
        {session?.authenticated &&
          !session.driveConnected &&
          session.oauthConfigured && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200/80 bg-amber-50/70 px-3 py-2 text-[12.5px] text-amber-900 sm:px-6">
              <span>
                Tài khoản của bạn đang ở chế độ Demo. Kết nối Google Drive cá nhân để quản lý và tìm kiếm tệp thật bằng AI.
              </span>
              <a
                href="/api/auth/google?intent=connect-drive"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[#2563EB] px-3 py-1.5 text-[12px] font-semibold text-white transition-colors hover:bg-[#1D4ED8]"
              >
                <HardDrive className="h-3.5 w-3.5" />
                <span>Kết nối Google Drive</span>
              </a>
            </div>
          )}

        {/* Sub-header: Breadcrumbs + Mobile Quick View/Sort + Scrollable Filter Chips */}
        <div className="flex flex-col gap-2 border-b border-[#F2F1ED] px-3 py-2 sm:flex-row sm:items-center sm:justify-between sm:px-6 sm:py-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1 overflow-x-auto text-[13.5px]">
              {activeView === "my-drive" ? (
                breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === breadcrumbs.length - 1;
                  return (
                    <div
                      key={crumb.id}
                      className="flex shrink-0 items-center gap-1"
                    >
                      {idx > 0 && (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#A1A1AA]" />
                      )}
                      <button
                        type="button"
                        onClick={() => handleOpenFolder(crumb.id)}
                        onDragOver={(e) => {
                          if (!hasInternalDriveDrag(e.dataTransfer)) return;
                          if (
                            !canDropIntoFolder(
                              draggingItemIds,
                              crumb.id,
                              folderId
                            )
                          ) {
                            return;
                          }
                          e.preventDefault();
                          e.stopPropagation();
                          e.dataTransfer.dropEffect = "move";
                          if (dropTargetFolderId !== crumb.id) {
                            setDropTargetFolderId(crumb.id);
                          }
                        }}
                        onDragLeave={() => {
                          if (dropTargetFolderId === crumb.id) {
                            setDropTargetFolderId(null);
                          }
                        }}
                        onDrop={(e) => {
                          if (!hasInternalDriveDrag(e.dataTransfer)) return;
                          e.preventDefault();
                          e.stopPropagation();
                          setDropTargetFolderId(null);
                          const ids = parseDraggedIds(
                            e.dataTransfer.getData(DRIVE_ITEMS_DND_MIME)
                          );
                          if (
                            canDropIntoFolder(ids, crumb.id, folderId)
                          ) {
                            void handleBulkMove(ids, crumb.id, crumb.name);
                          }
                        }}
                        className={`max-w-[160px] truncate rounded-md px-1.5 py-0.5 transition-[background-color,color,box-shadow] duration-150 sm:max-w-none ${
                          dropTargetFolderId === crumb.id
                            ? "bg-blue-100 font-semibold text-blue-700 ring-2 ring-[#2563EB]"
                            : isLast
                              ? "font-semibold text-[#18181B]"
                              : "cursor-pointer font-medium text-[#71717A] hover:bg-zinc-100 hover:text-[#18181B]"
                        }`}
                      >
                        {crumb.name}
                      </button>
                    </div>
                  );
                })
              ) : (
                <span className="font-semibold text-[#18181B]">
                  {VIEW_TITLES[activeView]}
                </span>
              )}
            </div>

            {/* Mobile-only compact Sort + Layout toggle */}
            {activeView !== "photos" && (
              <div className="flex shrink-0 items-center gap-1 sm:hidden">
                <button
                  type="button"
                  onClick={() =>
                    toggleSort(
                      sortBy === "modifiedTime"
                        ? "name"
                        : sortBy === "name"
                          ? "size"
                          : "modifiedTime"
                    )
                  }
                  aria-label="Sắp xếp"
                  className="flex h-8 items-center gap-1 rounded-lg border border-[#E7E6E2] bg-white px-2 text-[11.5px] font-medium text-[#52525B]"
                >
                  <ArrowDownUp className="h-3 w-3" />
                  <span>
                    {sortBy === "name"
                      ? "Tên"
                      : sortBy === "size"
                        ? "Nặng"
                        : "Mới"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    handleChangeLayoutMode(
                      layoutMode === "grid" ? "list" : "grid"
                    )
                  }
                  aria-label="Đổi dạng hiển thị"
                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-[#E7E6E2] bg-white text-[#52525B]"
                >
                  {layoutMode === "grid" ? (
                    <List className="h-3.5 w-3.5" />
                  ) : (
                    <LayoutGrid className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            )}
          </div>

          {/* Quick File-Type Filter Chips */}
          {activeView !== "photos" && (
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:pb-0">
              {TYPE_FILTERS.map((f) => {
                const count = filterCounts[f.id];
                if (f.id !== "all" && count === 0) return null;
                const active = typeFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setTypeFilter(f.id)}
                    className={`flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium transition-[background-color,color] duration-150 ${
                      active
                        ? "bg-[#18181B] text-white"
                        : "bg-[#F2F1ED] text-[#52525B] hover:bg-[#E7E6E2] hover:text-[#18181B]"
                    }`}
                  >
                    <span>{f.label}</span>
                    <span
                      className={`font-mono text-[10.5px] tabular-nums ${
                        active ? "text-zinc-300" : "text-[#71717A]"
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Workspace Content + Docked Right Panel (AI Assistant OR File Preview) */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <div className="flex-1 overflow-y-auto px-4 py-5 sm:px-6">
            {activeView === "photos" ? (
              <PhotosPickerView
                isGoogleAuthenticated={Boolean(session?.authenticated)}
                safeMode={safeMode}
                onConnectGoogle={handleConnectGoogle}
                onSavedToDrive={(filename) => {
                  pushToast(`Đã lưu "${filename}" vào Google Drive`);
                }}
                onNotify={pushToast}
              />
            ) : loading && items.length === 0 ? (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div
                    key={i}
                    className="h-36 animate-pulse rounded-xl border border-[#F2F1ED] bg-[#FAF9F7]"
                  />
                ))}
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-24 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#F2F1ED] text-[#71717A]">
                  <FolderOpen className="h-6 w-6" />
                </div>
                <h3 className="mt-4 text-[15px] font-semibold text-[#18181B]">
                  {searchQuery
                    ? `Không tìm thấy tệp chứa "${searchQuery}"`
                    : typeFilter !== "all"
                      ? "Không có tệp thuộc loại này trong thư mục hiện tại"
                      : activeView === "trash"
                        ? "Thùng rác đang trống"
                        : "Thư mục này chưa có tệp nào"}
                </h3>
                <p className="mt-1 max-w-sm text-[13px] text-[#71717A]">
                  {searchQuery
                    ? "Bạn có thể hỏi Trợ lý AI để tìm theo ngữ nghĩa hoặc nội dung bên trong tệp."
                    : "Kéo thả tệp vào đây hoặc nhấn Tải lên để thêm tài liệu mới."}
                </p>
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => handleAskAiFromTopBar()}
                    className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-[13px] font-medium text-white hover:bg-[#1D4ED8]"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    Hỏi Trợ lý AI về &ldquo;{searchQuery}&rdquo;
                  </button>
                )}
              </div>
            ) : layoutMode === "grid" ? (
              <div className="space-y-6">
                {/* Multi-select Bulk Action Bar */}
                {selectedIds.size > 0 && (
                  <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/95 px-3.5 py-2 text-[12.5px] text-blue-950 shadow-sm backdrop-blur-xs">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#2563EB] px-1.5 font-mono text-[11px] font-semibold text-white">
                        {selectedIds.size}
                      </span>
                      <span className="font-medium">
                        Đã chọn {selectedIds.size} mục · kéo bất kỳ mục nào để di chuyển hàng loạt
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSelectedIds(new Set(orderedVisibleIds))}
                        className="cursor-pointer rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-[12px] font-medium text-blue-800 hover:bg-blue-100/60"
                      >
                        Chọn tất cả
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAttachItemsToAi(Array.from(selectedIds))}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[12px] font-medium text-white hover:bg-indigo-700"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>Hỏi AI</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBulkStar(Array.from(selectedIds))}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-[12px] font-medium text-amber-700 hover:bg-amber-50"
                      >
                        <Star className="h-3.5 w-3.5" />
                        <span>Gắn sao</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBulkTrash(Array.from(selectedIds))}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-[12px] font-medium text-rose-700 hover:bg-rose-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Xóa</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedIds(new Set());
                          lastSelectedIdRef.current = null;
                        }}
                        aria-label="Bỏ chọn"
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-blue-700 hover:bg-blue-100"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {/* Folders Section — single click opens immediately */}
                {folders.length > 0 && (
                  <section>
                    <h2 className="mb-3 text-[12px] font-semibold text-[#71717A]">
                      Thư mục ({folders.length})
                    </h2>
                    <div
                      className={`grid grid-cols-1 gap-2.5 sm:grid-cols-2 ${
                        hasRightPane
                          ? "xl:grid-cols-2 2xl:grid-cols-3"
                          : "lg:grid-cols-3 xl:grid-cols-4"
                      }`}
                    >
                      {folders.map((folder) => {
                        const isChecked = selectedIds.has(folder.id);
                        const isBeingDragged = draggingItemIds.includes(folder.id);
                        const isDropTarget = dropTargetFolderId === folder.id;
                        return (
                        <div
                          key={folder.id}
                          draggable={!folder.trashed}
                          onDragStart={(e) => handleItemDragStart(folder, e)}
                          onDragEnd={handleItemDragEnd}
                          onDragOver={(e) => {
                            if (folder.trashed || !hasInternalDriveDrag(e.dataTransfer)) return;
                            if (!canDropIntoFolder(draggingItemIds, folder.id, folderId)) return;
                            e.preventDefault();
                            e.stopPropagation();
                            e.dataTransfer.dropEffect = "move";
                            if (dropTargetFolderId !== folder.id) {
                              setDropTargetFolderId(folder.id);
                            }
                          }}
                          onDragLeave={() => {
                            if (dropTargetFolderId === folder.id) {
                              setDropTargetFolderId(null);
                            }
                          }}
                          onDrop={(e) => {
                            if (folder.trashed || !hasInternalDriveDrag(e.dataTransfer)) return;
                            e.preventDefault();
                            e.stopPropagation();
                            setDropTargetFolderId(null);
                            const ids = parseDraggedIds(
                              e.dataTransfer.getData(DRIVE_ITEMS_DND_MIME)
                            );
                            if (canDropIntoFolder(ids, folder.id, folderId)) {
                              void handleBulkMove(ids, folder.id, folder.name);
                            }
                          }}
                          onClick={(e) =>
                            handleItemInteractiveClick(folder, e, () =>
                              handleOpenFolder(folder.id)
                            )
                          }
                          className={`group relative flex cursor-pointer items-center justify-between gap-2.5 rounded-xl border px-3.5 py-3 transition-[border-color,background-color,box-shadow,opacity,transform] duration-150 ${
                            openMenuId === folder.id ? "z-20" : ""
                          } ${isBeingDragged ? "opacity-50 scale-[0.98]" : ""} ${
                            isDropTarget
                              ? "border-[#2563EB] bg-blue-50/80 ring-2 ring-[#2563EB]"
                              : isChecked
                                ? "border-[#2563EB] bg-blue-50/35 ring-2 ring-blue-500/20"
                                : "border-[#E7E6E2] bg-white hover:border-zinc-300 hover:bg-[#FAF9F7]"
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <button
                              type="button"
                              aria-label={`Chọn ${folder.name}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleSelectItem(folder.id, e.shiftKey);
                              }}
                              className={`flex h-4.5 w-4.5 shrink-0 cursor-pointer items-center justify-center rounded border transition-opacity ${
                                isChecked
                                  ? "border-[#2563EB] bg-[#2563EB] text-white opacity-100"
                                  : selectedIds.size > 0
                                    ? "border-zinc-300 bg-white opacity-100 hover:border-[#2563EB]"
                                    : "border-zinc-300 bg-white opacity-0 group-hover:opacity-100 hover:border-[#2563EB]"
                              }`}
                            >
                              {isChecked && <Check className="h-3 w-3" />}
                            </button>
                            <FileIcon item={folder} size="sm" />
                            <div className="min-w-0">
                              <div className="truncate text-[13.5px] font-medium text-[#18181B]">
                                {folder.name}
                              </div>
                              <div className="whitespace-nowrap text-[11.5px] text-[#71717A]">
                                {formatRelativeDate(folder.modifiedTime)}
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-0.5">
                            {folder.starred && (
                              <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
                            )}
                            <ItemActionMenu
                              isAdmin={true}
                              item={folder}
                              isOpen={openMenuId === folder.id}
                              onToggle={() =>
                                setOpenMenuId(
                                  openMenuId === folder.id ? null : folder.id
                                )
                              }
                              onOpen={() => handleOpenFolder(folder.id)}
                              onDownload={() => handleDownload(folder)}
                              onRename={() => setRenameTarget(folder)}
                              onMove={() => openMoveModal(folder)}
                              onToggleStar={() => handleToggleStar(folder)}
                              onTrash={() => handleTrash(folder)}
                              onRestore={() => handleRestore(folder)}
                              onDeletePermanent={() =>
                                handleDeletePermanent(folder)
                              }
                            />
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  </section>
                )}

                {/* Files Section */}
                {files.length > 0 && (
                  <section>
                    <h2 className="mb-3 text-[12px] font-semibold text-[#71717A]">
                      Tệp ({files.length})
                    </h2>
                    <div
                      className={`grid grid-cols-2 gap-2.5 sm:grid-cols-2 sm:gap-3 ${
                        hasRightPane
                          ? "xl:grid-cols-2 2xl:grid-cols-3"
                          : "lg:grid-cols-3 xl:grid-cols-4"
                      }`}
                    >
                      {files.map((file) => {
                        const isSelected =
                          rightPane === "preview" &&
                          selectedItem?.id === file.id;
                        const isChecked = selectedIds.has(file.id);
                        const isBeingDragged = draggingItemIds.includes(file.id);
                        const imagePreview =
                          file.mimeType.startsWith("image/") &&
                          file.previewContent?.startsWith("data:")
                            ? file.previewContent
                            : file.thumbnailLink;

                        return (
                          <div
                            key={file.id}
                            draggable={!file.trashed}
                            onDragStart={(e) => handleItemDragStart(file, e)}
                            onDragEnd={handleItemDragEnd}
                            onClick={(e) =>
                              handleItemInteractiveClick(file, e, () =>
                                handleSelectFile(file, false)
                              )
                            }
                            className={`group relative flex cursor-pointer flex-col rounded-xl border transition-[border-color,background-color,box-shadow,opacity,transform] duration-150 ${
                              openMenuId === file.id ? "z-20" : ""
                            } ${isBeingDragged ? "opacity-50 scale-[0.98]" : ""} ${
                              isChecked || isSelected
                                ? "border-[#2563EB] bg-blue-50/25 ring-2 ring-blue-500/20"
                                : "border-[#E7E6E2] bg-white hover:border-zinc-300 hover:bg-[#FAF9F7]/50"
                            }`}
                          >
                            {/* Preview Thumbnail Area */}
                            <div className="relative flex h-24 items-center justify-center overflow-hidden rounded-t-[11px] border-b border-[#F2F1ED] bg-[#FAF9F7] sm:h-32">
                              <button
                                type="button"
                                aria-label={`Chọn ${file.name}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleSelectItem(file.id, e.shiftKey);
                                }}
                                className={`absolute right-2.5 top-2.5 z-10 flex h-5 w-5 cursor-pointer items-center justify-center rounded-md border shadow-xs transition-opacity ${
                                  isChecked
                                    ? "border-[#2563EB] bg-[#2563EB] text-white opacity-100"
                                    : selectedIds.size > 0
                                      ? "border-zinc-300 bg-white/95 opacity-100 hover:border-[#2563EB]"
                                      : "border-zinc-300 bg-white/95 opacity-0 group-hover:opacity-100 hover:border-[#2563EB]"
                                }`}
                              >
                                {isChecked && <Check className="h-3.5 w-3.5" />}
                              </button>
                              {safeMode ? (
                                <div className="flex flex-col items-center gap-1.5">
                                  <FileIcon item={file} size="md" />
                                  <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#71717A]">
                                    <EyeOff className="h-3 w-3" />
                                    Đã ẩn xem trước
                                  </span>
                                </div>
                              ) : imagePreview ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img
                                  src={imagePreview}
                                  alt={file.name}
                                  referrerPolicy="no-referrer"
                                  className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                                />
                              ) : (
                                <FileIcon item={file} size="lg" />
                              )}

                              {!file.trashed && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleToggleStar(file);
                                  }}
                                  aria-label="Gắn sao"
                                  className={`absolute left-2.5 top-2.5 flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg bg-white/90 backdrop-blur-xs transition-opacity duration-150 ${
                                    file.starred
                                      ? "opacity-100"
                                      : "opacity-0 group-hover:opacity-100"
                                  }`}
                                >
                                  <Star
                                    className={`h-3.5 w-3.5 ${
                                      file.starred
                                        ? "fill-amber-400 text-amber-500"
                                        : "text-[#71717A]"
                                    }`}
                                  />
                                </button>
                              )}
                            </div>

                            {/* Card Footer */}
                            <div className="flex items-start justify-between gap-2 p-3">
                              <div className="min-w-0">
                                <div className="truncate text-[13.5px] font-medium text-[#18181B]">
                                  {file.name}
                                </div>
                                <div className="mt-1 flex items-center gap-2 text-[11.5px] text-[#71717A]">
                                  <span className="font-mono tabular-nums">
                                    {formatBytes(file.size)}
                                  </span>
                                  <span>·</span>
                                  <span>
                                    {formatRelativeDate(file.modifiedTime)}
                                  </span>
                                </div>
                              </div>

                              <ItemActionMenu
                                isAdmin={true}
                                item={file}
                                isOpen={openMenuId === file.id}
                                onToggle={() =>
                                  setOpenMenuId(
                                    openMenuId === file.id ? null : file.id
                                  )
                                }
                                onOpen={() => handleSelectFile(file, false)}
                                onDownload={() => handleDownload(file)}
                                onRename={() => setRenameTarget(file)}
                                onMove={() => openMoveModal(file)}
                                onToggleStar={() => handleToggleStar(file)}
                                onTrash={() => handleTrash(file)}
                                onRestore={() => handleRestore(file)}
                                onDeletePermanent={() =>
                                  handleDeletePermanent(file)
                                }
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                )}
              </div>
            ) : (
              /* List Table View */
              <div className="space-y-3">
                {selectedIds.size > 0 && (
                  <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50/95 px-3.5 py-2 text-[12.5px] text-blue-950 shadow-sm backdrop-blur-xs">
                    <div className="flex items-center gap-2">
                      <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#2563EB] px-1.5 font-mono text-[11px] font-semibold text-white">
                        {selectedIds.size}
                      </span>
                      <span className="font-medium">
                        Đã chọn {selectedIds.size} mục · kéo bất kỳ mục nào để di chuyển hàng loạt
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setSelectedIds(new Set(orderedVisibleIds))}
                        className="cursor-pointer rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-[12px] font-medium text-blue-800 hover:bg-blue-100/60"
                      >
                        Chọn tất cả
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAttachItemsToAi(Array.from(selectedIds))}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-indigo-600 px-2.5 py-1 text-[12px] font-medium text-white hover:bg-indigo-700"
                      >
                        <Sparkles className="h-3.5 w-3.5" />
                        <span>Hỏi AI</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBulkStar(Array.from(selectedIds))}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-[12px] font-medium text-amber-700 hover:bg-amber-50"
                      >
                        <Star className="h-3.5 w-3.5" />
                        <span>Gắn sao</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBulkTrash(Array.from(selectedIds))}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-[12px] font-medium text-rose-700 hover:bg-rose-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Xóa</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedIds(new Set());
                          lastSelectedIdRef.current = null;
                        }}
                        aria-label="Bỏ chọn"
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-blue-700 hover:bg-blue-100"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              <div className="overflow-hidden rounded-xl border border-[#E7E6E2]">
                <table className="w-full border-collapse text-left">
                  <thead>
                    <tr className="border-b border-[#E7E6E2] bg-[#FAF9F7] text-[12px] font-semibold text-[#71717A]">
                      <th className="px-4 py-2.5">
                        <button
                          type="button"
                          onClick={() => toggleSort("name")}
                          className="cursor-pointer hover:text-[#18181B]"
                        >
                          Tên
                        </button>
                      </th>
                      <th className="hidden px-4 py-2.5 sm:table-cell">Loại</th>
                      <th className="hidden px-4 py-2.5 md:table-cell">
                        <button
                          type="button"
                          onClick={() => toggleSort("modifiedTime")}
                          className="cursor-pointer hover:text-[#18181B]"
                        >
                          Sửa đổi
                        </button>
                      </th>
                      <th className="px-4 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => toggleSort("size")}
                          className="cursor-pointer hover:text-[#18181B]"
                        >
                          Kích thước
                        </button>
                      </th>
                      <th className="w-12 px-2 py-2.5" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F2F1ED] text-[13.5px]">
                    {filteredItems.map((item) => {
                      const isSelected =
                        rightPane === "preview" &&
                        selectedItem?.id === item.id;
                      const isChecked = selectedIds.has(item.id);
                      const isBeingDragged = draggingItemIds.includes(item.id);
                      const isDropTarget =
                        item.isFolder && dropTargetFolderId === item.id;
                      return (
                        <tr
                          key={item.id}
                          draggable={!item.trashed}
                          onDragStart={(e) => handleItemDragStart(item, e)}
                          onDragEnd={handleItemDragEnd}
                          onDragOver={
                            item.isFolder && !item.trashed
                              ? (e) => {
                                  if (!hasInternalDriveDrag(e.dataTransfer)) return;
                                  if (
                                    !canDropIntoFolder(
                                      draggingItemIds,
                                      item.id,
                                      folderId
                                    )
                                  ) {
                                    return;
                                  }
                                  e.preventDefault();
                                  e.stopPropagation();
                                  e.dataTransfer.dropEffect = "move";
                                  if (dropTargetFolderId !== item.id) {
                                    setDropTargetFolderId(item.id);
                                  }
                                }
                              : undefined
                          }
                          onDragLeave={
                            item.isFolder
                              ? () => {
                                  if (dropTargetFolderId === item.id) {
                                    setDropTargetFolderId(null);
                                  }
                                }
                              : undefined
                          }
                          onDrop={
                            item.isFolder && !item.trashed
                              ? (e) => {
                                  if (!hasInternalDriveDrag(e.dataTransfer)) return;
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setDropTargetFolderId(null);
                                  const ids = parseDraggedIds(
                                    e.dataTransfer.getData(DRIVE_ITEMS_DND_MIME)
                                  );
                                  if (
                                    canDropIntoFolder(ids, item.id, folderId)
                                  ) {
                                    void handleBulkMove(ids, item.id, item.name);
                                  }
                                }
                              : undefined
                          }
                          onClick={(e) =>
                            handleItemInteractiveClick(item, e, () =>
                              handleSelectFile(item, false)
                            )
                          }
                          className={`group cursor-pointer transition-colors duration-100 ${
                            isBeingDragged ? "opacity-50" : ""
                          } ${
                            isDropTarget
                              ? "bg-blue-100/80 ring-2 ring-inset ring-[#2563EB]"
                              : isChecked || isSelected
                                ? "bg-blue-50/55"
                                : "hover:bg-[#FAF9F7]"
                          }`}
                        >
                          <td className="px-4 py-2.5">
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                aria-label={`Chọn ${item.name}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleSelectItem(item.id, e.shiftKey);
                                }}
                                className={`flex h-4.5 w-4.5 shrink-0 cursor-pointer items-center justify-center rounded border transition-opacity ${
                                  isChecked
                                    ? "border-[#2563EB] bg-[#2563EB] text-white opacity-100"
                                    : selectedIds.size > 0
                                      ? "border-zinc-300 bg-white opacity-100 hover:border-[#2563EB]"
                                      : "border-zinc-300 bg-white opacity-0 group-hover:opacity-100 hover:border-[#2563EB]"
                                }`}
                              >
                                {isChecked && <Check className="h-3 w-3" />}
                              </button>
                              <FileIcon item={item} size="sm" />
                              <span className="truncate font-medium text-[#18181B]">
                                {item.name}
                              </span>
                              {item.starred && (
                                <Star className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400" />
                              )}
                            </div>
                          </td>
                          <td className="hidden px-4 py-2.5 text-[12.5px] text-[#71717A] sm:table-cell">
                            {getFileKindLabel(item)}
                          </td>
                          <td className="hidden px-4 py-2.5 text-[12.5px] text-[#71717A] md:table-cell">
                            {formatRelativeDate(item.modifiedTime)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-[12.5px] tabular-nums text-[#52525B]">
                            {item.isFolder ? "—" : formatBytes(item.size)}
                          </td>
                          <td className="px-2 py-2.5 text-right">
                            <ItemActionMenu
                              isAdmin={true}
                              item={item}
                              isOpen={openMenuId === item.id}
                              onToggle={() =>
                                setOpenMenuId(
                                  openMenuId === item.id ? null : item.id
                                )
                              }
                              onOpen={() => handleSelectFile(item, false)}
                              onDownload={() => handleDownload(item)}
                              onRename={() => setRenameTarget(item)}
                              onMove={() => openMoveModal(item)}
                              onToggleStar={() => handleToggleStar(item)}
                              onTrash={() => handleTrash(item)}
                              onRestore={() => handleRestore(item)}
                              onDeletePermanent={() =>
                                handleDeletePermanent(item)
                              }
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              </div>
            )}
          </div>

          {/* Responsive Right Pane: full-screen overlay on mobile (< lg), docked side panel on desktop (>= lg).
              Single mounted AiAssistantPanel preserves streaming state across breakpoints! */}
          <div
            className={
              hasRightPane
                ? "fixed inset-0 z-40 flex justify-end bg-white lg:static lg:z-auto lg:h-full lg:bg-transparent"
                : "hidden lg:block"
            }
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setRightPane("none");
            }}
          >
            <AiAssistantPanel
              open={rightPane === "ai"}
              onClose={() => setRightPane("none")}
              onSelectMatch={handleAiSelectMatch}
              onOpenAiSettings={() => setAiSettingsOpen(true)}
              aiConfig={session?.ai || null}
              currentFiles={items}
              mode={driveMode}
              isAdmin={true}
              externalQuery={aiExternalQuery}
              hydratedHistory={aiTurns}
              onClearHistory={handleClearAiHistory}
              onMessageCountChange={setAiMessageCount}
              onUploadPastedFiles={handleUploadFiles}
              externalAttachedFiles={aiAttachedFiles}
              onDropDriveItemIds={handleAttachItemsToAi}
            />
            {rightPane === "preview" && (() => {
              const previewIdx = selectedItem
                ? files.findIndex((f) => f.id === selectedItem.id)
                : -1;
              return (
              <FilePreviewDrawer
                key={`${selectedItem?.id || "none"}:${safeMode ? "safe" : "open"}`}
                item={selectedItem}
                mode={driveMode}
                safeMode={safeMode}
                isAdmin={true}
                canReturnToAi={openedFromAi || aiMessageCount > 0}
                onReturnToAi={() => setRightPane("ai")}
                hasPrev={previewIdx > 0}
                hasNext={previewIdx >= 0 && previewIdx < files.length - 1}
                onPrevFile={() => {
                  if (previewIdx > 0) setSelectedItem(files[previewIdx - 1]);
                }}
                onNextFile={() => {
                  if (previewIdx >= 0 && previewIdx < files.length - 1) {
                    setSelectedItem(files[previewIdx + 1]);
                  }
                }}
                onNotify={pushToast}
                onClose={() => {
                  setRightPane("none");
                  setSelectedItem(null);
                }}
                onDownload={handleDownload}
                onRename={(item) => setRenameTarget(item)}
                onMove={(item) => openMoveModal(item)}
                onToggleStar={handleToggleStar}
                onTrash={handleTrash}
                onRestore={handleRestore}
                onDeletePermanent={handleDeletePermanent}
              />
              );
            })()}
          </div>
        </div>

        {/* Mobile Bottom Navigation Bar (native-feel 44px+ touch targets) */}
        <nav
          aria-label="Điều hướng di động"
          className="flex shrink-0 items-center justify-around border-t border-[#E7E6E2] bg-white px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-1.5 md:hidden"
        >
          <button
            type="button"
            onClick={() => handleSelectView("my-drive")}
            className={`flex min-h-[44px] min-w-[56px] flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10.5px] font-medium ${
              activeView === "my-drive" && rightPane !== "ai"
                ? "text-[#2563EB]"
                : "text-[#71717A]"
            }`}
          >
            <HardDrive className="h-5 w-5" />
            <span>Drive</span>
          </button>
          <button
            type="button"
            onClick={() => handleSelectView("recent")}
            className={`flex min-h-[44px] min-w-[56px] flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10.5px] font-medium ${
              activeView === "recent" && rightPane !== "ai"
                ? "text-[#2563EB]"
                : "text-[#71717A]"
            }`}
          >
            <Clock className="h-5 w-5" />
            <span>Gần đây</span>
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="flex h-11 w-11 items-center justify-center rounded-full bg-[#2563EB] text-white shadow-sm active:scale-[0.95] disabled:opacity-50"
            aria-label="Tải tệp lên"
          >
            <Upload className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => handleSelectView("photos")}
            className={`flex min-h-[44px] min-w-[56px] flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10.5px] font-medium ${
              activeView === "photos" && rightPane !== "ai"
                ? "text-[#2563EB]"
                : "text-[#71717A]"
            }`}
          >
            <ImageIcon className="h-5 w-5" />
            <span>Photos</span>
          </button>
          <button
            type="button"
            onClick={() =>
              setRightPane((prev) => (prev === "ai" ? "none" : "ai"))
            }
            className={`relative flex min-h-[44px] min-w-[56px] flex-col items-center justify-center gap-0.5 rounded-lg px-2 text-[10.5px] font-medium ${
              rightPane === "ai" ? "text-indigo-600" : "text-[#71717A]"
            }`}
          >
            <Sparkles className="h-5 w-5" />
            <span>AI Agent</span>
            {aiMessageCount > 0 && (
              <span className="absolute right-2 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-indigo-600 px-1 font-mono text-[9px] font-semibold text-white">
                {aiMessageCount}
              </span>
            )}
          </button>
        </nav>
      </main>

      {/* Drag & Drop Full-Screen Overlay */}
      {isDraggingOver && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-blue-600/10 backdrop-blur-[2px]">
          <div className="flex flex-col items-center rounded-2xl border-2 border-dashed border-[#2563EB] bg-white px-10 py-8 shadow-2xl">
            <UploadCloud className="h-10 w-10 text-[#2563EB]" />
            <p className="mt-3 text-[15px] font-semibold text-[#18181B]">
              Thả tệp vào đây để tải lên
            </p>
            <p className="mt-1 text-[12.5px] text-[#71717A]">
              Sẽ lưu vào thư mục hiện tại
            </p>
          </div>
        </div>
      )}

      {/* Focused Modals (Forms & Configuration only) */}
      <AiSettingsModal
        open={aiSettingsOpen}
        onClose={() => setAiSettingsOpen(false)}
        config={session?.ai || null}
        onSaved={(updatedAi) => {
          setSession((prev) => (prev ? { ...prev, ai: updatedAi } : prev));
          pushToast(
            `Đã lưu AI Provider: ${updatedAi.provider.toUpperCase()} (${updatedAi.activeModel})`
          );
        }}
      />

      <NewFolderModal
        open={newFolderOpen}
        onClose={() => setNewFolderOpen(false)}
        onCreate={handleCreateFolder}
      />

      <RenameModal
        item={renameTarget}
        onClose={() => setRenameTarget(null)}
        onRename={handleRename}
      />

      <MoveModal
        item={moveTarget}
        folders={allFolders}
        onClose={() => setMoveTarget(null)}
        onMove={handleMove}
      />

      <OAuthSetupModal
        open={oauthSetupOpen}
        onClose={() => setOauthSetupOpen(false)}
      />

      {isAdmin && (
        <AdminUsersModal
          open={adminModalOpen}
          onClose={() => setAdminModalOpen(false)}
          currentUserId={session?.user?.id}
        />
      )}

      {/* Per-Task Progress % Tray */}
      <TaskProgressTray tasks={tasks} onDismiss={dismissTask} />

      {/* Toast Stack */}
      <div className="pointer-events-none fixed bottom-20 left-3 right-3 z-40 flex flex-col gap-2 sm:bottom-5 sm:left-auto sm:right-5">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`animate-toast-enter rounded-xl px-4 py-2.5 text-[13px] font-medium shadow-lg ${
              t.tone === "error"
                ? "bg-rose-600 text-white"
                : "bg-[#18181B] text-white"
            }`}
          >
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}

interface ItemActionMenuProps {
  item: DriveItem;
  isAdmin?: boolean;
  isOpen: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onDownload: () => void;
  onRename: () => void;
  onMove: () => void;
  onToggleStar: () => void;
  onTrash: () => void;
  onRestore: () => void;
  onDeletePermanent: () => void;
}

function ItemActionMenu({
  item,
  isAdmin = true,
  isOpen,
  onToggle,
  onOpen,
  onDownload,
  onRename,
  onMove,
  onToggleStar,
  onTrash,
  onRestore,
  onDeletePermanent,
}: ItemActionMenuProps) {
  return (
    <div
      className="relative"
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-label="Thao tác"
        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg text-[#71717A] transition-[background-color,color] duration-150 hover:bg-zinc-100 hover:text-[#18181B]"
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>

      {isOpen && (
        <div className="animate-modal-enter absolute right-0 top-8 z-40 w-44 origin-top-right rounded-xl border border-[#E7E6E2] bg-white p-1.5 text-[13px] shadow-xl sm:w-48">
          <button
            type="button"
            onClick={() => {
              onToggle();
              onOpen();
            }}
            className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#18181B] hover:bg-[#FAF9F7]"
          >
            <FolderOpen className="h-3.5 w-3.5 text-[#71717A]" />
            {item.isFolder ? "Mở thư mục" : "Xem trước"}
          </button>

          {!item.trashed && (
            <>
              {!item.isFolder && (
                <button
                  type="button"
                  onClick={() => {
                    onToggle();
                    onDownload();
                  }}
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#18181B] hover:bg-[#FAF9F7]"
                >
                  <Download className="h-3.5 w-3.5 text-[#71717A]" />
                  Tải xuống
                </button>
              )}
              {isAdmin && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      onToggle();
                      onRename();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#18181B] hover:bg-[#FAF9F7]"
                  >
                    <Pencil className="h-3.5 w-3.5 text-[#71717A]" />
                    Đổi tên
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onToggle();
                      onMove();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#18181B] hover:bg-[#FAF9F7]"
                  >
                    <FolderInput className="h-3.5 w-3.5 text-[#71717A]" />
                    Di chuyển
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onToggle();
                      onToggleStar();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#18181B] hover:bg-[#FAF9F7]"
                  >
                    <Star
                      className={`h-3.5 w-3.5 ${
                        item.starred
                          ? "fill-amber-400 text-amber-500"
                          : "text-[#71717A]"
                      }`}
                    />
                    {item.starred ? "Bỏ gắn sao" : "Gắn sao"}
                  </button>
                  <div className="my-1 h-px bg-[#F2F1ED]" />
                  <button
                    type="button"
                    onClick={() => {
                      onToggle();
                      onTrash();
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-600 hover:bg-rose-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Chuyển vào thùng rác
                  </button>
                </>
              )}
            </>
          )}

          {item.trashed && isAdmin && (
            <>
              <button
                type="button"
                onClick={() => {
                  onToggle();
                  onRestore();
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[#2563EB] hover:bg-blue-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Khôi phục
              </button>
              <button
                type="button"
                onClick={() => {
                  onToggle();
                  onDeletePermanent();
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-rose-600 hover:bg-rose-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Xóa vĩnh viễn
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
