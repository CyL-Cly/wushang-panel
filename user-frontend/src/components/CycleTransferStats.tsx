import type React from "react";
import type { CycleTransferStats, NezhaServer } from "@/types/nezha-api";

import { CycleTransferStatsClient } from "./CycleTransferStatsClient";

interface CycleTransferStatsProps {
	serverList: NezhaServer[];
	cycleStats: CycleTransferStats;
	className?: string;
}

export type CycleTransferItem = {
	key: string;
	name: string;
	from: string;
	to: string;
	max: number;
	serverId: string;
	serverName: string;
	transfer: number;
	nextUpdate: string;
};

export function getCycleTransferItems(
	cycleStats: CycleTransferStats | undefined | null,
	serverList: Pick<NezhaServer, "id">[] | undefined | null,
): CycleTransferItem[] {
	if (!serverList?.length || !cycleStats) return [];
	const serverIds = new Set(serverList.map((server) => String(server.id)));
	const items: CycleTransferItem[] = [];
	for (const [cycleId, cycleData] of Object.entries(cycleStats)) {
		if (!cycleData?.server_name) continue;
		for (const [serverId, serverName] of Object.entries(
			cycleData.server_name,
		)) {
			if (!serverIds.has(serverId)) continue;
			const transfer = cycleData.transfer?.[serverId] || 0;
			const nextUpdate = cycleData.next_update?.[serverId];
			if (!transfer && !nextUpdate) continue;
			const max =
				typeof cycleData.max === "object" && cycleData.max !== null
					? cycleData.max[serverId]
					: cycleData.max;
			const from =
				typeof cycleData.from === "object" && cycleData.from !== null
					? cycleData.from[serverId]
					: cycleData.from;
			const to =
				typeof cycleData.to === "object" && cycleData.to !== null
					? cycleData.to[serverId]
					: cycleData.to;
			if (!max || !from || !to) continue;
			items.push({
				key: `${cycleId}-${serverId}`,
				name: cycleData.name,
				from,
				to,
				max,
				serverId,
				serverName,
				transfer,
				nextUpdate: nextUpdate || "",
			});
		}
	}
	return items;
}

export const CycleTransferStatsCard: React.FC<CycleTransferStatsProps> = ({
	serverList,
	cycleStats,
	className,
}) => {
	const items = getCycleTransferItems(cycleStats, serverList);
	if (items.length === 0) {
		return null;
	}

	return (
		<section className="grid grid-cols-1 md:grid-cols-3 gap-3">
			{items.map((item) => (
				<CycleTransferStatsClient
					key={item.key}
					name={item.name}
					from={item.from}
					to={item.to}
					max={item.max}
					serverStats={[
						{
							serverId: item.serverId,
							serverName: item.serverName,
							transfer: item.transfer,
							nextUpdate: item.nextUpdate,
						},
					]}
					className={className}
				/>
			))}
		</section>
	);
};

export default CycleTransferStatsCard;
