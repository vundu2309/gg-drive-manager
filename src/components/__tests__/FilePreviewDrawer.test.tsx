import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FilePreviewDrawer } from "@/components/FilePreviewDrawer";
import type { DriveItem } from "@/types/drive";

const sampleFile: DriveItem = {
  id: "file-123",
  name: "Secret-Photo.png",
  mimeType: "image/png",
  isFolder: false,
  size: 2_048_000,
  modifiedTime: new Date().toISOString(),
  createdTime: new Date().toISOString(),
  parents: ["root"],
  starred: false,
  trashed: false,
  previewContent: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
};

function makeProps(overrides: Partial<React.ComponentProps<typeof FilePreviewDrawer>> = {}) {
  return {
    item: sampleFile,
    mode: "demo" as const,
    safeMode: false,
    onClose: vi.fn(),
    onDownload: vi.fn(),
    onRename: vi.fn(),
    onMove: vi.fn(),
    onToggleStar: vi.fn(),
    onTrash: vi.fn(),
    onRestore: vi.fn(),
    onDeletePermanent: vi.fn(),
    ...overrides,
  };
}

describe("FilePreviewDrawer", () => {
  it("renders image preview when Safe Mode is OFF", () => {
    render(<FilePreviewDrawer {...makeProps({ safeMode: false })} />);
    expect(screen.getByText("Secret-Photo.png")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Secret-Photo.png" })).toBeInTheDocument();
  });

  it("blocks preview when Safe Mode is ON and allows temporary reveal", async () => {
    const user = userEvent.setup();
    render(<FilePreviewDrawer {...makeProps({ safeMode: true })} />);

    expect(screen.getByText("Safe Mode đang bật")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: "Secret-Photo.png" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Hiện tạm tệp này/i }));
    expect(screen.getByRole("img", { name: "Secret-Photo.png" })).toBeInTheDocument();
  });

  it("shows return-to-AI button when opened from AI search", async () => {
    const user = userEvent.setup();
    const onReturnToAi = vi.fn();
    render(
      <FilePreviewDrawer
        {...makeProps({ canReturnToAi: true, onReturnToAi })}
      />
    );

    const backBtn = screen.getByRole("button", {
      name: /Quay lại cuộc hội thoại Trợ lý AI/i,
    });
    await user.click(backBtn);
    expect(onReturnToAi).toHaveBeenCalledTimes(1);
  });
});
