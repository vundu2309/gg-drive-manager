import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TaskProgressTray } from "@/components/TaskProgressTray";

describe("TaskProgressTray", () => {
  it("renders per-task percentage progress bars and dismiss button", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();

    render(
      <TaskProgressTray
        tasks={[
          {
            id: "t-1",
            label: 'Tải lên "video.mp4"',
            detail: "12 MB / 20 MB",
            progress: 60,
            status: "running",
          },
          {
            id: "t-2",
            label: 'Đổi tên thành "report.pdf"',
            detail: "Đã đổi tên thành công",
            progress: 100,
            status: "done",
          },
        ]}
        onDismiss={onDismiss}
      />
    );

    expect(screen.getByText('Tải lên "video.mp4"')).toBeInTheDocument();
    expect(screen.getByText("60%")).toBeInTheDocument();
    expect(screen.getByText("100%")).toBeInTheDocument();

    const bars = screen.getAllByRole("progressbar");
    expect(bars).toHaveLength(2);
    expect(bars[0]).toHaveAttribute("aria-valuenow", "60");
    expect(bars[1]).toHaveAttribute("aria-valuenow", "100");

    const closeButtons = screen.getAllByRole("button", {
      name: /Đóng tiến trình/i,
    });
    await user.click(closeButtons[0]);
    expect(onDismiss).toHaveBeenCalledWith("t-1");
  });
});
