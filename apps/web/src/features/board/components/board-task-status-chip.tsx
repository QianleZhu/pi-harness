import { Chip } from "@heroui/react";
import type { BoardTask } from "../api/board-task-api";
import type { BoardTaskStatus } from "../constants/board-task";
import { getBoardTaskDisplayStatus, getBoardTaskStatusLabel } from "../utils/board-format";
import "./board-task-status-chip.css";

/** 按当前任务自身数据生成状态标签，文案和颜色共用一个展示状态。 */
export function BoardTaskStatusChip(
  props: { className: string } & ({ task: BoardTask } | { status: BoardTaskStatus }),
) {
  const status = "task" in props ? getBoardTaskDisplayStatus(props.task) : props.status;

  return (
    <Chip className={props.className} data-task-status={status} size="sm" variant="soft">
      {getBoardTaskStatusLabel(status)}
    </Chip>
  );
}
