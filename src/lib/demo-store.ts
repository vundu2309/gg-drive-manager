import type {
  BreadcrumbItem,
  DriveItem,
  DriveView,
  SortDirection,
  SortField,
  StorageQuota,
} from "@/types/drive";

export const FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";

const now = Date.now();
const hour = 3600 * 1000;
const day = 24 * hour;

function daysAgo(n: number): string {
  return new Date(now - n * day).toISOString();
}

function hoursAgo(n: number): string {
  return new Date(now - n * hour).toISOString();
}

function createInitialItems(): DriveItem[] {
  const owner = {
    displayName: "Demo Workspace",
    emailAddress: "demo@driveflow.app",
  };

  return [
    // Root Folders
    {
      id: "folder-projects",
      name: "Dự án 2026",
      mimeType: FOLDER_MIME_TYPE,
      isFolder: true,
      size: 0,
      modifiedTime: hoursAgo(3),
      createdTime: daysAgo(60),
      parents: ["root"],
      starred: true,
      trashed: false,
      owners: [owner],
      description: "Tài liệu thiết kế, lộ trình sản phẩm và mã nguồn dự án năm 2026",
      tags: ["project", "roadmap", "product", "2026", "dự án"],
    },
    {
      id: "folder-finance",
      name: "Tài chính & Hóa đơn",
      mimeType: FOLDER_MIME_TYPE,
      isFolder: true,
      size: 0,
      modifiedTime: daysAgo(2),
      createdTime: daysAgo(90),
      parents: ["root"],
      starred: false,
      trashed: false,
      owners: [owner],
      description: "Báo cáo doanh thu, hóa đơn VAT, bảng lương và ngân sách quý",
      tags: ["finance", "invoice", "budget", "tài chính", "hóa đơn", "báo cáo"],
    },
    {
      id: "folder-media",
      name: "Hình ảnh & Media",
      mimeType: FOLDER_MIME_TYPE,
      isFolder: true,
      size: 0,
      modifiedTime: daysAgo(1),
      createdTime: daysAgo(45),
      parents: ["root"],
      starred: true,
      trashed: false,
      owners: [owner],
      description: "Ảnh chụp sản phẩm, banner marketing, video demo và asset thương hiệu",
      tags: ["media", "images", "video", "design", "ảnh", "hình ảnh"],
    },
    {
      id: "folder-learning",
      name: "Nghiên cứu & AI Notes",
      mimeType: FOLDER_MIME_TYPE,
      isFolder: true,
      size: 0,
      modifiedTime: daysAgo(4),
      createdTime: daysAgo(30),
      parents: ["root"],
      starred: false,
      trashed: false,
      owners: [owner],
      description: "Ghi chú nghiên cứu LLM, kiến trúc hệ thống và tài liệu học tập",
      tags: ["ai", "research", "notes", "học tập", "nghiên cứu"],
    },

    // Root Files
    {
      id: "file-roadmap-q4",
      name: "Kế hoạch sản phẩm Q4-2026.md",
      mimeType: "text/markdown",
      isFolder: false,
      size: 48200,
      modifiedTime: hoursAgo(2),
      createdTime: daysAgo(12),
      parents: ["root"],
      starred: true,
      trashed: false,
      owners: [owner],
      description: "Lộ trình phát triển tính năng AI Search, đồng bộ đa thiết bị và tối ưu hiệu năng",
      tags: ["roadmap", "kế hoạch", "product", "q4", "ai", "markdown"],
      previewContent: `# Kế hoạch sản phẩm Q4 2026\n\n## 1. Mục tiêu trọng tâm\n- Ra mắt tính năng **Tìm kiếm file bằng AI** hỗ trợ ngôn ngữ tự nhiên tiếng Việt & tiếng Anh.\n- Rút ngắn thời gian tải danh sách thư mục lớn xuống dưới 180ms.\n- Hỗ trợ xem trước nhanh (Quick Preview) cho PDF, ảnh, Markdown và code.\n\n## 2. Lộ trình triển khai\n- **Tháng 10**: Tích hợp Google Drive API v3 + OAuth 2.0.\n- **Tháng 11**: Bộ lọc ngữ nghĩa AI & phân loại dung lượng.\n- **Tháng 12**: Tối ưu trải nghiệm mobile & bàn phím (Command Palette).\n`,
    },
    {
      id: "file-financial-report",
      name: "Báo cáo tài chính Q3-2026.pdf",
      mimeType: "application/pdf",
      isFolder: false,
      size: 4_850_000,
      modifiedTime: daysAgo(3),
      createdTime: daysAgo(15),
      parents: ["root"],
      starred: true,
      trashed: false,
      owners: [owner],
      description: "Tổng hợp doanh thu, chi phí hạ tầng cloud và tăng trưởng người dùng quý 3",
      tags: ["báo cáo", "tài chính", "pdf", "q3", "doanh thu", "finance", "report"],
      previewContent: `BÁO CÁO TÀI CHÍNH QUÝ 3 / 2026\n\n• Tổng doanh thu: 2.48 tỷ VNĐ (+24% so với Q2)\n• Chi phí hạ tầng Cloud & AI API: 310 triệu VNĐ\n• Biên lợi nhuận ròng: 41.2%\n• Điểm nổi bật: Tỷ lệ giữ chân khách hàng đạt 94.5%.\n`,
    },
    {
      id: "file-brand-deck",
      name: "Pitch Deck — DriveFlow AI.pptx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      isFolder: false,
      size: 14_200_000,
      modifiedTime: daysAgo(5),
      createdTime: daysAgo(20),
      parents: ["root"],
      starred: false,
      trashed: false,
      owners: [owner],
      description: "Slide giới thiệu sản phẩm cho nhà đầu tư, gồm demo AI Search và số liệu tăng trưởng",
      tags: ["slide", "pitch", "deck", "presentation", "investor", "thuyết trình"],
      previewContent: `Slide 1: DriveFlow AI — Quản lý Google Drive thông minh\nSlide 2: Vấn đề tìm kiếm file truyền thống theo tên chính xác\nSlide 3: AI Semantic Search hiểu ngữ cảnh tiếng Việt\nSlide 4: Kiến trúc bảo mật OAuth 2.0 trực tiếp với Google`,
    },

    // Files inside "Dự án 2026"
    {
      id: "file-architecture",
      name: "System Architecture Spec.md",
      mimeType: "text/markdown",
      isFolder: false,
      size: 92_400,
      modifiedTime: hoursAgo(6),
      createdTime: daysAgo(18),
      parents: ["folder-projects"],
      starred: false,
      trashed: false,
      owners: [owner],
      description: "Tài liệu kiến trúc Next.js App Router, OAuth 2.0 session và Google Drive API v3",
      tags: ["architecture", "spec", "nextjs", "api", "kỹ thuật", "backend"],
      previewContent: `# System Architecture\n\n## Core Layers\n1. **Auth Layer**: Signed JWT httpOnly cookie + Google OAuth2 refresh token rotation.\n2. **Drive Abstraction**: Unified service switching cleanly between Google Drive API v3 and Demo Mode.\n3. **AI Search Engine**: Natural language intent parser -> structured filters + semantic ranking.\n`,
    },
    {
      id: "file-api-config",
      name: "drive-sync-config.json",
      mimeType: "application/json",
      isFolder: false,
      size: 6_420,
      modifiedTime: daysAgo(1),
      createdTime: daysAgo(10),
      parents: ["folder-projects"],
      starred: false,
      trashed: false,
      owners: [owner],
      description: "Cấu hình đồng bộ webhook, rate limit và bộ đệm metadata",
      tags: ["json", "config", "sync", "cấu hình", "code"],
      previewContent: JSON.stringify(
        {
          syncIntervalMs: 30000,
          maxUploadSizeMb: 100,
          aiSearch: {
            enabled: true,
            languages: ["vi", "en"],
            maxCandidates: 150,
          },
          cache: { ttlSeconds: 120 },
        },
        null,
        2
      ),
    },
    {
      id: "file-design-tokens",
      name: "UI Design System Tokens.pdf",
      mimeType: "application/pdf",
      isFolder: false,
      size: 8_720_000,
      modifiedTime: daysAgo(7),
      createdTime: daysAgo(25),
      parents: ["folder-projects"],
      starred: true,
      trashed: false,
      owners: [owner],
      description: "Hệ thống màu sắc, typography, spacing và quy chuẩn component cho web app",
      tags: ["ui", "ux", "design", "tokens", "pdf", "thiết kế"],
      previewContent: `UI DESIGN SYSTEM TOKENS\n\n• Surface: #FAF9F7 / #FFFFFF\n• Ink Primary: #141413\n• Accent Cobalt: #2563EB\n• Radius Scale: 8px / 12px / 16px\n• Motion: cubic-bezier(0.22, 1, 0.36, 1)`,
    },

    // Files inside "Tài chính & Hóa đơn"
    {
      id: "file-budget-sheet",
      name: "Ngân sách vận hành 2026.xlsx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      isFolder: false,
      size: 1_240_000,
      modifiedTime: daysAgo(2),
      createdTime: daysAgo(40),
      parents: ["folder-finance"],
      starred: false,
      trashed: false,
      owners: [owner],
      description: "Bảng tính chi tiết ngân sách nhân sự, cloud server và marketing 12 tháng",
      tags: ["excel", "sheet", "budget", "ngân sách", "tài chính", "bảng tính"],
      previewContent: `Hạng mục | Q1 | Q2 | Q3 | Q4\nCloud & Infra | 85M | 92M | 105M | 115M\nMarketing | 120M | 140M | 160M | 200M\nAI API Credits | 35M | 48M | 62M | 75M`,
    },
    {
      id: "file-vat-invoice",
      name: "HoaDon_VAT_CloudServer_T11.pdf",
      mimeType: "application/pdf",
      isFolder: false,
      size: 620_000,
      modifiedTime: daysAgo(9),
      createdTime: daysAgo(9),
      parents: ["folder-finance"],
      starred: false,
      trashed: false,
      owners: [owner],
      description: "Hóa đơn giá trị gia tăng dịch vụ máy chủ tháng 11/2026",
      tags: ["hóa đơn", "vat", "pdf", "invoice", "cloud", "tài chính"],
      previewContent: `HÓA ĐƠN GIÁ TRỊ GIA TĂNG (VAT)\nSố hóa đơn: INV-2026-1108\nDịch vụ: Hạ tầng Cloud Server & Storage\nTổng thanh toán: 18,450,000 VNĐ`,
    },

    // Files inside "Hình ảnh & Media"
    {
      id: "file-hero-banner",
      name: "Banner-RaMat-SanPham.svg",
      mimeType: "image/svg+xml",
      isFolder: false,
      size: 385_000,
      modifiedTime: hoursAgo(12),
      createdTime: daysAgo(6),
      parents: ["folder-media"],
      starred: true,
      trashed: false,
      owners: [owner],
      description: "Ảnh banner chính giới thiệu giao diện DriveFlow cho chiến dịch ra mắt",
      tags: ["ảnh", "banner", "image", "svg", "marketing", "hình ảnh"],
      previewContent: `data:image/svg+xml;utf8,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#0f172a"/><stop offset="55%" stop-color="#1d4ed8"/><stop offset="100%" stop-color="#0ea5e9"/></linearGradient></defs><rect width="800" height="450" rx="24" fill="url(#g)"/><circle cx="660" cy="110" r="140" fill="#ffffff" fill-opacity="0.08"/><circle cx="150" cy="390" r="180" fill="#38bdf8" fill-opacity="0.14"/><text x="64" y="195" fill="#ffffff" font-family="system-ui,sans-serif" font-size="48" font-weight="700">DriveFlow AI</text><text x="64" y="248" fill="#dbeafe" font-family="system-ui,sans-serif" font-size="22">Quản lý Google Drive hiện đại với tìm kiếm ngữ nghĩa AI</text><rect x="64" y="292" width="210" height="44" rx="12" fill="#ffffff"/><text x="98" y="320" fill="#0f172a" font-family="system-ui,sans-serif" font-size="16" font-weight="600">Khám phá ngay →</text></svg>`
      )}`,
    },
    {
      id: "file-team-photo",
      name: "Anh-Team-Retreat-DaLat.svg",
      mimeType: "image/svg+xml",
      isFolder: false,
      size: 6_450_000,
      modifiedTime: daysAgo(14),
      createdTime: daysAgo(14),
      parents: ["folder-media"],
      starred: false,
      trashed: false,
      owners: [owner],
      description: "Ảnh kỷ niệm chuyến du lịch Đà Lạt cùng cả team kỹ thuật",
      tags: ["ảnh", "du lịch", "đà lạt", "team", "photo", "image", "hình ảnh"],
      previewContent: `data:image/svg+xml;utf8,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#fb923c"/><stop offset="55%" stop-color="#f472b6"/><stop offset="100%" stop-color="#4c1d95"/></linearGradient></defs><rect width="800" height="450" fill="url(#sky)"/><circle cx="620" cy="130" r="56" fill="#fef08a" fill-opacity="0.9"/><path d="M0 320 L190 210 L360 300 L560 185 L800 310 L800 450 L0 450 Z" fill="#1e1b4b" fill-opacity="0.72"/><path d="M0 365 L240 275 L460 350 L680 265 L800 340 L800 450 L0 450 Z" fill="#0f172a"/><text x="48" y="410" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="22" font-weight="600">Đà Lạt Team Retreat • 2026</text></svg>`
      )}`,
    },
    {
      id: "file-demo-video",
      name: "Demo-AI-Search-Walkthrough.mp4",
      mimeType: "video/mp4",
      isFolder: false,
      size: 68_400_000,
      modifiedTime: daysAgo(3),
      createdTime: daysAgo(4),
      parents: ["folder-media"],
      starred: false,
      trashed: false,
      owners: [owner],
      description: "Video quay màn hình demo tính năng tìm kiếm file bằng AI và kéo thả upload",
      tags: ["video", "mp4", "demo", "ai", "walkthrough", "media"],
    },

    // Files inside "Nghiên cứu & AI Notes"
    {
      id: "file-llm-notes",
      name: "Ghi chú Prompt Engineering & RAG.md",
      mimeType: "text/markdown",
      isFolder: false,
      size: 31_800,
      modifiedTime: daysAgo(4),
      createdTime: daysAgo(21),
      parents: ["folder-learning"],
      starred: false,
      trashed: false,
      owners: [owner],
      description: "Tổng hợp kỹ thuật tối ưu prompt, structured output và semantic search cho tài liệu cá nhân",
      tags: ["ai", "llm", "rag", "prompt", "notes", "ghi chú", "nghiên cứu"],
      previewContent: `# Ghi chú Prompt Engineering & RAG\n\n- Luôn tách bước **Intent Extraction** (JSON schema rõ ràng) khỏi bước **Ranking**.\n- Chuẩn hóa dấu tiếng Việt khi đối chiếu từ khóa để tăng recall.\n- Giải thích ngắn gọn lý do khớp (matchReason) giúp người dùng tin tưởng kết quả AI.`,
    },

    // Trashed file
    {
      id: "file-old-draft",
      name: "Ban-nhap-bao-cao-cu-2025.docx",
      mimeType:
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      isFolder: false,
      size: 2_150_000,
      modifiedTime: daysAgo(35),
      createdTime: daysAgo(120),
      parents: ["root"],
      starred: false,
      trashed: true,
      owners: [owner],
      description: "Bản nháp cũ năm 2025 đã chuyển vào thùng rác",
      tags: ["draft", "bản nháp", "docx", "2025", "trash"],
    },
  ];
}

declare global {
  var __demoDriveItems: DriveItem[] | undefined;
}

function getItems(): DriveItem[] {
  if (!globalThis.__demoDriveItems) {
    globalThis.__demoDriveItems = createInitialItems();
  }
  return globalThis.__demoDriveItems;
}

export const demoStore = {
  listFiles(options: {
    folderId?: string;
    view?: DriveView;
    query?: string;
    sortBy?: SortField;
    sortDir?: SortDirection;
  }): DriveItem[] {
    const {
      folderId = "root",
      view = "my-drive",
      query = "",
      sortBy = "modifiedTime",
      sortDir = "desc",
    } = options;

    const q = query.trim().toLowerCase();
    let items = [...getItems()];

    if (view === "trash") {
      items = items.filter((item) => item.trashed);
    } else if (view === "starred") {
      items = items.filter((item) => !item.trashed && item.starred);
    } else if (view === "recent") {
      items = items.filter((item) => !item.trashed && !item.isFolder);
    } else {
      items = items.filter((item) => !item.trashed);
      if (!q) {
        items = items.filter((item) => item.parents.includes(folderId));
      }
    }

    if (q) {
      items = items.filter(
        (item) =>
          item.name.toLowerCase().includes(q) ||
          (item.description || "").toLowerCase().includes(q) ||
          (item.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    }

    items.sort((a, b) => {
      // Keep folders first in my-drive view
      if (view === "my-drive" && a.isFolder !== b.isFolder) {
        return a.isFolder ? -1 : 1;
      }

      let cmp = 0;
      if (sortBy === "name") {
        cmp = a.name.localeCompare(b.name, "vi");
      } else if (sortBy === "size") {
        cmp = a.size - b.size;
      } else {
        cmp =
          new Date(a.modifiedTime).getTime() -
          new Date(b.modifiedTime).getTime();
      }
      return sortDir === "asc" ? cmp : -cmp;
    });

    return items;
  },

  getAllFiles(includeTrash = false): DriveItem[] {
    return getItems().filter((item) => (includeTrash ? true : !item.trashed));
  },

  getById(id: string): DriveItem | undefined {
    return getItems().find((item) => item.id === id);
  },

  listAllFolders(): DriveItem[] {
    return getItems()
      .filter((item) => item.isFolder && !item.trashed)
      .sort((a, b) => a.name.localeCompare(b.name, "vi"));
  },

  getBreadcrumbs(folderId: string): BreadcrumbItem[] {
    const trail: BreadcrumbItem[] = [];
    let currentId: string | undefined = folderId;
    const visited = new Set<string>();

    while (currentId && currentId !== "root" && !visited.has(currentId)) {
      visited.add(currentId);
      const folder = getItems().find((i) => i.id === currentId);
      if (!folder) break;
      trail.unshift({ id: folder.id, name: folder.name });
      currentId = folder.parents[0];
    }

    trail.unshift({ id: "root", name: "Drive của tôi" });
    return trail;
  },

  getQuota(): StorageQuota {
    const items = getItems();
    const usageInDrive = items
      .filter((i) => !i.trashed)
      .reduce((sum, i) => sum + i.size, 0);
    const usageInDriveTrash = items
      .filter((i) => i.trashed)
      .reduce((sum, i) => sum + i.size, 0);
    // Add realistic baseline usage (3.82 GB) + active items
    const baseline = 3_820_000_000;
    return {
      limit: 15 * 1024 * 1024 * 1024, // 15 GB
      usage: baseline + usageInDrive + usageInDriveTrash,
      usageInDrive: baseline + usageInDrive,
      usageInDriveTrash,
    };
  },

  createFolder(name: string, parentId = "root"): DriveItem {
    const nowIso = new Date().toISOString();
    const item: DriveItem = {
      id: `folder-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: name.trim() || "Thư mục mới",
      mimeType: FOLDER_MIME_TYPE,
      isFolder: true,
      size: 0,
      modifiedTime: nowIso,
      createdTime: nowIso,
      parents: [parentId || "root"],
      starred: false,
      trashed: false,
      owners: [
        { displayName: "Demo Workspace", emailAddress: "demo@driveflow.app" },
      ],
      description: "Thư mục mới tạo trong Demo Workspace",
      tags: ["folder", "thư mục"],
    };
    getItems().unshift(item);
    return item;
  },

  uploadFile(params: {
    name: string;
    mimeType: string;
    size: number;
    parentId?: string;
    previewContent?: string;
  }): DriveItem {
    const nowIso = new Date().toISOString();
    const item: DriveItem = {
      id: `file-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: params.name,
      mimeType: params.mimeType || "application/octet-stream",
      isFolder: false,
      size: params.size,
      modifiedTime: nowIso,
      createdTime: nowIso,
      parents: [params.parentId || "root"],
      starred: false,
      trashed: false,
      owners: [
        { displayName: "Demo Workspace", emailAddress: "demo@driveflow.app" },
      ],
      description: "File vừa tải lên",
      tags: ["upload", params.name.split(".").pop()?.toLowerCase() || "file"],
      previewContent: params.previewContent,
    };
    getItems().unshift(item);
    return item;
  },

  updateFile(
    id: string,
    patch: {
      name?: string;
      starred?: boolean;
      trashed?: boolean;
      targetFolderId?: string;
    }
  ): DriveItem | null {
    const item = getItems().find((i) => i.id === id);
    if (!item) return null;

    if (typeof patch.name === "string" && patch.name.trim()) {
      item.name = patch.name.trim();
    }
    if (typeof patch.starred === "boolean") {
      item.starred = patch.starred;
    }
    if (typeof patch.trashed === "boolean") {
      item.trashed = patch.trashed;
    }
    if (typeof patch.targetFolderId === "string" && patch.targetFolderId) {
      if (patch.targetFolderId !== item.id) {
        item.parents = [patch.targetFolderId];
      }
    }
    item.modifiedTime = new Date().toISOString();
    return item;
  },

  deletePermanently(id: string): boolean {
    const items = getItems();
    const idx = items.findIndex((i) => i.id === id);
    if (idx === -1) return false;
    items.splice(idx, 1);
    return true;
  },
};
