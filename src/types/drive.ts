export type DriveView = "my-drive" | "recent" | "starred" | "trash" | "photos";

export type SortField = "name" | "modifiedTime" | "size";
export type SortDirection = "asc" | "desc";

export type AiProviderId = "gemini" | "openai" | "ollama" | "none";

export interface AiConfigPublic {
  provider: AiProviderId;
  configured: boolean;
  hasGeminiKey: boolean;
  hasOpenAiKey: boolean;
  hasVoyageKey?: boolean;
  geminiModel: string;
  openAiBaseUrl?: string;
  openAiModel: string;
  voyageEmbedModel?: string;
  voyageRerankModel?: string;
  useVoyageRerank?: boolean;
  ollamaBaseUrl: string;
  ollamaModel: string;
  ollamaEmbedModel: string;
  activeModel: string;
}

export interface DriveOwner {
  displayName: string;
  emailAddress: string;
  photoLink?: string;
}

export interface DriveItem {
  id: string;
  name: string;
  mimeType: string;
  isFolder: boolean;
  size: number;
  modifiedTime: string;
  createdTime: string;
  parents: string[];
  starred: boolean;
  trashed: boolean;
  webViewLink?: string;
  webContentLink?: string;
  thumbnailLink?: string;
  owners?: DriveOwner[];
  description?: string;
  tags?: string[];
  previewContent?: string;
}

export interface BreadcrumbItem {
  id: string;
  name: string;
}

export interface StorageQuota {
  limit: number;
  usage: number;
  usageInDrive: number;
  usageInDriveTrash: number;
}

export type UserRole = "admin" | "member";

export interface UserProfile {
  id?: string;
  username?: string;
  name: string;
  email: string;
  picture?: string;
  role: UserRole;
}

export interface DriveSessionInfo {
  mode: "google" | "demo";
  authenticated: boolean;
  oauthConfigured: boolean;
  masterDriveConnected?: boolean;
  masterDriveEmail?: string;
  ai: AiConfigPublic;
  user: UserProfile;
}

export interface AiSearchMatch extends DriveItem {
  relevanceScore: number;
  vectorSimilarity?: number;
  matchReason: string;
}

export interface AiSearchResponse {
  query: string;
  answer?: string;
  interpretedIntent: string;
  explanation: string;
  provider: AiProviderId;
  model: string;
  usedEmbeddings: boolean;
  usedPgVector?: boolean;
  degraded?: boolean;
  totalScanned: number;
  items: AiSearchMatch[];
}

export interface PickedPhotoItem {
  id: string;
  filename: string;
  mimeType: string;
  type: "PHOTO" | "VIDEO";
  createTime: string;
  baseUrl: string;
  width?: number;
  height?: number;
  savedToDriveId?: string;
}

export interface PhotoPickerSession {
  id: string;
  pickerUri: string;
  mediaItemsSet: boolean;
  pollIntervalMs: number;
}

export type ChatReplyTarget =
  | {
      kind: "message";
      messageId: string;
      role: "user" | "assistant";
      excerpt: string;
    }
  | {
      kind: "file";
      fileId: string;
      fileName: string;
      mimeType: string;
      isFolder?: boolean;
      size?: number;
      cachedExcerpt?: string;
    };
