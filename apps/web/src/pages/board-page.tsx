import type { BoardRouteSearch } from "../features/board";
import { BoardPage as BoardView } from "../features/board/views/board-page";

export interface BoardPageProps {
  onSearchChange: (
    updater: Partial<BoardRouteSearch> | ((prev: BoardRouteSearch) => BoardRouteSearch),
    replace?: boolean,
  ) => void;
  search: BoardRouteSearch;
}

export function BoardPage({ onSearchChange, search }: BoardPageProps) {
  return <BoardView search={search} onSearchChange={onSearchChange} />;
}
