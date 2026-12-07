import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  AiAssistantPanel,
  type AiChatTurn,
} from "@/components/AiAssistantPanel";
import type { AiConfigPublic, DriveItem } from "@/types/drive";

const configuredAi: AiConfigPublic = {
  provider: "gemini",
  configured: true,
  hasGeminiKey: true,
  hasOpenAiKey: false,
  geminiModel: "gemini-3.5-flash-lite",
  openAiModel: "gpt-4o-mini",
  ollamaBaseUrl: "http://localhost:11434",
  ollamaModel: "qwen2.5:7b",
  ollamaEmbedModel: "nomic-embed-text",
  activeModel: "gemini-3.5-flash-lite",
};

const googleDriveFiles: DriveItem[] = [
  {
    id: "g-1",
    name: "music-player-react.rar",
    mimeType: "application/x-rar-compressed",
    isFolder: false,
    size: 98_000_000,
    modifiedTime: "2026-12-01T00:00:00Z",
    createdTime: "2026-12-01T00:00:00Z",
    parents: ["root"],
    starred: false,
    trashed: false,
  },
  {
    id: "g-2",
    name: "vacation.png",
    mimeType: "image/png",
    isFolder: false,
    size: 2_500_000,
    modifiedTime: "2026-12-02T00:00:00Z",
    createdTime: "2026-12-02T00:00:00Z",
    parents: ["root"],
    starred: false,
    trashed: false,
  },
];

function StatefulPanel(props: {
  mode: "google" | "demo";
  onSelectMatch?: (item: DriveItem) => void;
}) {
  const [turns, setTurns] = useState<AiChatTurn[]>([]);
  return (
    <AiAssistantPanel
      open
      onClose={vi.fn()}
      onSelectMatch={props.onSelectMatch || vi.fn()}
      onOpenAiSettings={vi.fn()}
      aiConfig={configuredAi}
      currentFiles={googleDriveFiles}
      mode={props.mode}
      turns={turns}
      onTurnsChange={setTurns}
    />
  );
}

describe("AiAssistantPanel", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("shows dynamic prompts tailored to real Google Drive files (no fake Demo Q3 revenue prompt)", () => {
    render(<StatefulPanel mode="google" />);
    expect(
      screen.queryByText(/Doanh thu quý 3 là bao nhiêu/i)
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/Những tệp nào có dung lượng lớn nhất/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Tìm các file dự án, mã nguồn hoặc file nén/i)
    ).toBeInTheDocument();
  });

  it("supports multi-turn conversation, displays scanned count, and allows clicking matched file", async () => {
    const user = userEvent.setup();
    const onSelectMatch = vi.fn();

    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          query: "tìm file react",
          answer: "Tìm thấy 1 dự án React của bạn.",
          interpretedIntent: "Tìm file dự án React",
          explanation: "Khớp tên file",
          provider: "gemini",
          model: "gemini-3.5-flash-lite",
          usedEmbeddings: true,
          totalScanned: 240,
          items: [
            {
              ...googleDriveFiles[0],
              relevanceScore: 95,
              matchReason: "Tệp nén dự án React",
            },
          ],
        }),
        { status: 200 }
      )
    );

    render(<StatefulPanel mode="google" onSelectMatch={onSelectMatch} />);

    const input = screen.getByPlaceholderText(/Hỏi tiếp hoặc mô tả tệp cần tìm/i);
    await user.type(input, "tìm file react{enter}");

    await waitFor(() => {
      expect(screen.getByText("Tìm thấy 1 dự án React của bạn.")).toBeInTheDocument();
    });
    expect(screen.getByText(/Đã quét 240 tệp/i)).toBeInTheDocument();

    // Click matched file card
    await user.click(screen.getByText("music-player-react.rar"));
    expect(onSelectMatch).toHaveBeenCalledTimes(1);

    // Ask a follow-up question in the same thread
    await user.type(input, "còn ảnh nào không?{enter}");
    await waitFor(() => {
      expect(screen.getByText("còn ảnh nào không?")).toBeInTheDocument();
    });
    // First question still remains in conversation history
    expect(screen.getByText("tìm file react")).toBeInTheDocument();
  });
});
