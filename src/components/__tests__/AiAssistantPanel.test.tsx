import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AiConfigPublic, DriveItem } from "@/types/drive";

const sendMessageMock = vi.fn();
const setMessagesMock = vi.fn();
const stopMock = vi.fn();

const mockChatState: {
  messages: Array<Record<string, unknown>>;
  status: string;
  error: Error | undefined;
} = {
  messages: [],
  status: "ready",
  error: undefined,
};

vi.mock("@ai-sdk/react", () => ({
  useChat: () => ({
    messages: mockChatState.messages,
    sendMessage: sendMessageMock,
    setMessages: setMessagesMock,
    status: mockChatState.status,
    stop: stopMock,
    error: mockChatState.error,
  }),
}));

import { AiAssistantPanel } from "@/components/AiAssistantPanel";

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
    name: "fish-clip.mp4",
    mimeType: "video/mp4",
    isFolder: false,
    size: 2_500_000,
    modifiedTime: "2026-12-02T00:00:00Z",
    createdTime: "2026-12-02T00:00:00Z",
    parents: ["root"],
    starred: false,
    trashed: false,
  },
];

describe("AiAssistantPanel (Streaming Tool-Calling Agent)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockChatState.messages = [];
    mockChatState.status = "ready";
    mockChatState.error = undefined;
  });

  it("shows dynamic prompts tailored to real Google Drive files (no fake Demo Q3 revenue prompt)", () => {
    render(
      <AiAssistantPanel
        open
        onClose={vi.fn()}
        onSelectMatch={vi.fn()}
        onOpenAiSettings={vi.fn()}
        aiConfig={configuredAi}
        currentFiles={googleDriveFiles}
        mode="google"
      />
    );

    expect(
      screen.queryByText(/Doanh thu quý 3 là bao nhiêu/i)
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(/Thống kê nhanh số lượng tệp/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Tìm 5 video mới nhất/i)
    ).toBeInTheDocument();
  });

  it("sends messages via useChat and renders clickable file cards from search_drive_files tool output", async () => {
    const user = userEvent.setup();
    const onSelectMatch = vi.fn();

    mockChatState.messages = [
      {
        id: "m-1",
        role: "user",
        parts: [{ type: "text", text: "tìm file react" }],
      },
      {
        id: "m-2",
        role: "assistant",
        parts: [
          {
            type: "tool-search_drive_files",
            toolCallId: "tc-1",
            state: "output-available",
            input: { query: "react" },
            output: {
              totalScanned: 240,
              usedPgVector: true,
              count: 2,
              files: [
                { ...googleDriveFiles[0], similarity: 94 },
                { ...googleDriveFiles[1], similarity: 45 },
              ],
            },
          },
          {
            type: "text",
            text: "Tìm thấy 1 dự án React của bạn: music-player-react.rar.",
          },
        ],
      },
    ];

    render(
      <AiAssistantPanel
        open
        onClose={vi.fn()}
        onSelectMatch={onSelectMatch}
        onOpenAiSettings={vi.fn()}
        aiConfig={configuredAi}
        currentFiles={googleDriveFiles}
        mode="google"
      />
    );

    expect(screen.getByText(/Tìm thấy 1 dự án React của bạn/i)).toBeInTheDocument();
    expect(screen.getByText(/quét 240 tệp/i)).toBeInTheDocument();
    // Only the LLM-confirmed file card is shown; unconfirmed candidate fish-clip.mp4 stays hidden in collapsed pill
    expect(screen.queryByText("fish-clip.mp4")).not.toBeInTheDocument();

    const fileButtons = screen.getAllByText("music-player-react.rar");
    await user.click(fileButtons[fileButtons.length - 1]);
    expect(onSelectMatch).toHaveBeenCalledTimes(1);

    const input = screen.getByPlaceholderText(/Hỏi AI tìm tệp/i);
    await user.type(input, "nội dung file đó là gì?{enter}");
    expect(sendMessageMock).toHaveBeenCalledWith({
      text: "nội dung file đó là gì?",
    });
  });

  it("renders AI thinking/reasoning trace visibly and lets the user toggle it", async () => {
    const user = userEvent.setup();

    mockChatState.messages = [
      {
        id: "m-3",
        role: "user",
        parts: [{ type: "text", text: "có video cá nào không?" }],
      },
      {
        id: "m-4",
        role: "assistant",
        parts: [
          {
            type: "reasoning",
            text: "Người dùng muốn tìm video về cá. Tôi sẽ tìm các video và kiểm tra nội dung thực tế.",
            state: "done",
          },
          {
            type: "text",
            text: "Có 1 video quay bể cá cảnh: fish-clip.mp4.",
          },
        ],
      },
    ];

    render(
      <AiAssistantPanel
        open
        onClose={vi.fn()}
        onSelectMatch={vi.fn()}
        onOpenAiSettings={vi.fn()}
        aiConfig={configuredAi}
        currentFiles={googleDriveFiles}
        mode="google"
      />
    );

    const toggleBtn = screen.getByRole("button", {
      name: /Quá trình suy nghĩ của AI/i,
    });
    expect(toggleBtn).toBeInTheDocument();
    expect(
      screen.getByText(/Người dùng muốn tìm video về cá/i)
    ).toBeInTheDocument();

    // Collapse thinking block on click
    await user.click(toggleBtn);
    expect(
      screen.queryByText(/Người dùng muốn tìm video về cá/i)
    ).not.toBeInTheDocument();

    // Expand again on second click
    await user.click(toggleBtn);
    expect(
      screen.getByText(/Người dùng muốn tìm video về cá/i)
    ).toBeInTheDocument();
  });

  it("asks confirmation before clearing chat history and calls onClearHistory + setMessages([])", async () => {
    const user = userEvent.setup();
    const onClearHistory = vi.fn();

    mockChatState.messages = [
      {
        id: "m-5",
        role: "user",
        parts: [{ type: "text", text: "xin chào" }],
      },
    ];

    render(
      <AiAssistantPanel
        open
        onClose={vi.fn()}
        onSelectMatch={vi.fn()}
        onOpenAiSettings={vi.fn()}
        aiConfig={configuredAi}
        currentFiles={googleDriveFiles}
        mode="google"
        onClearHistory={onClearHistory}
      />
    );

    const trashBtn = screen.getByRole("button", {
      name: /Xóa lịch sử hội thoại/i,
    });
    await user.click(trashBtn);

    expect(
      screen.getByText(/Xóa toàn bộ lịch sử hội thoại\?/i)
    ).toBeInTheDocument();
    expect(onClearHistory).not.toHaveBeenCalled();

    const confirmBtn = screen.getByRole("button", { name: /^Xóa lịch sử$/i });
    await user.click(confirmBtn);

    expect(onClearHistory).toHaveBeenCalledTimes(1);
    expect(setMessagesMock).toHaveBeenCalledWith([]);
  });

  it("supports flexible reply to both messages and files in conversation and sends replyContext", async () => {
    const user = userEvent.setup();
    const onSelectMatch = vi.fn();

    mockChatState.messages = [
      {
        id: "m-10",
        role: "user",
        parts: [{ type: "text", text: "tìm file react" }],
      },
      {
        id: "m-11",
        role: "assistant",
        parts: [
          {
            type: "tool-search_drive_files",
            toolCallId: "tc-11",
            state: "output-available",
            input: { query: "react" },
            output: {
              totalScanned: 240,
              usedPgVector: true,
              count: 1,
              files: [{ ...googleDriveFiles[0], similarity: 94 }],
            },
          },
          {
            type: "text",
            text: "Tìm thấy dự án React: music-player-react.rar.",
          },
        ],
      },
    ];

    render(
      <AiAssistantPanel
        open
        onClose={vi.fn()}
        onSelectMatch={onSelectMatch}
        onOpenAiSettings={vi.fn()}
        aiConfig={configuredAi}
        currentFiles={googleDriveFiles}
        mode="google"
      />
    );

    // Click reply on the assistant message
    await user.click(
      screen.getByRole("button", { name: /Trả lời tin nhắn AI này/i })
    );
    expect(screen.getByText(/Đang trả lời \(1\)/i)).toBeInTheDocument();

    // Also click reply on the file card without triggering preview
    await user.click(
      screen.getByRole("button", {
        name: /Trả lời tệp music-player-react\.rar/i,
      })
    );
    expect(onSelectMatch).not.toHaveBeenCalled();
    expect(screen.getByText(/Đang trả lời \(2\)/i)).toBeInTheDocument();

    const input = screen.getByPlaceholderText(
      /Nhập câu hỏi trả lời cho ngữ cảnh đã chọn/i
    );
    await user.type(input, "giải thích chi tiết file này{enter}");

    expect(sendMessageMock).toHaveBeenCalledWith(
      {
        text: "giải thích chi tiết file này",
        metadata: {
          replyTargets: [
            {
              kind: "message",
              messageId: "m-11",
              role: "assistant",
              excerpt: "Tìm thấy dự án React: music-player-react.rar.",
            },
            {
              kind: "file",
              fileId: "g-1",
              fileName: "music-player-react.rar",
              mimeType: "application/x-rar-compressed",
              isFolder: false,
              size: 98_000_000,
              cachedExcerpt: undefined,
            },
          ],
        },
      },
      {
        body: {
          replyContext: [
            {
              kind: "message",
              messageId: "m-11",
              role: "assistant",
              excerpt: "Tìm thấy dự án React: music-player-react.rar.",
            },
            {
              kind: "file",
              fileId: "g-1",
              fileName: "music-player-react.rar",
              mimeType: "application/x-rar-compressed",
              isFolder: false,
              size: 98_000_000,
              cachedExcerpt: undefined,
            },
          ],
        },
      }
    );

    // Reply composer clears after sending
    expect(screen.queryByText(/Đang trả lời/i)).not.toBeInTheDocument();
  });
});
