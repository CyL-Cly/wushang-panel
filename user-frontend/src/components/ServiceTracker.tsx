import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { fetchService } from "@/lib/nezha-api";
import type { NezhaServer, ServiceData } from "@/types/nezha-api";

import {
	CycleTransferStatsCard,
	getCycleTransferItems,
} from "./CycleTransferStats";
import { Loader } from "./loading/Loader";
import ServiceTrackerClient from "./ServiceTrackerClient";

function processServiceData(serviceData: ServiceData) {
	const days = serviceData.up.map((up, index) => {
		const totalChecks = up + serviceData.down[index];
		const dailyUptime = totalChecks > 0 ? (up / totalChecks) * 100 : 0;
		return {
			completed: up > serviceData.down[index],
			date: new Date(Date.now() - (29 - index) * 24 * 60 * 60 * 1000),
			uptime: dailyUptime,
			delay: serviceData.delay[index] || 0,
		};
	});

	const totalUp = serviceData.up.reduce((a, b) => a + b, 0);
	const totalChecks =
		serviceData.up.reduce((a, b) => a + b, 0) +
		serviceData.down.reduce((a, b) => a + b, 0);
	const uptime = totalChecks > 0 ? (totalUp / totalChecks) * 100 : 0;

	const avgDelay =
		serviceData.delay.length > 0
			? serviceData.delay.reduce((a, b) => a + b, 0) / serviceData.delay.length
			: 0;

	return { days, uptime, avgDelay };
}

export function ServiceTracker({
	serverList,
	manageHref,
}: {
	serverList: NezhaServer[];
	manageHref?: string;
}) {
	const { t } = useTranslation();
	const { data: serviceData, isLoading } = useQuery({
		queryKey: ["service"],
		queryFn: () => fetchService(),
		refetchOnMount: true,
		refetchOnWindowFocus: true,
		refetchInterval: 10000,
		retry: false,
	});

	const serviceSummaries = useMemo(() => {
		return Object.entries(serviceData?.data?.services ?? {}).map(
			([name, data]) => ({
				...processServiceData(data),
				name,
				title: data.service_name,
			}),
		);
	}, [serviceData?.data?.services]);
	const cycleItems = useMemo(
		() =>
			getCycleTransferItems(
				serviceData?.data?.cycle_transfer_stats,
				serverList,
			),
		[serviceData?.data?.cycle_transfer_stats, serverList],
	);

	if (isLoading) {
		return (
			<div className="mt-4 text-sm font-medium flex items-center gap-1">
				<Loader visible={true} />
				{t("serviceTracker.loading")}
			</div>
		);
	}

	if (serviceSummaries.length === 0 && cycleItems.length === 0) {
		return (
			<div className="empty-strip service-empty-strip" role="status">
				<i className="empty-dot" aria-hidden="true" />
				<span className="empty-strip-msg">
					{t("serviceTracker.noService")}
				</span>
				{manageHref && (
					<a className="link empty-strip-toggle" href={manageHref}>
						{t("serviceTracker.addService")}
					</a>
				)}
			</div>
		);
	}

	return (
		<div className="mt-4 w-full mx-auto ">
			{cycleItems.length > 0 && serviceData?.data?.cycle_transfer_stats && (
				<CycleTransferStatsCard
					serverList={serverList}
					cycleStats={serviceData.data.cycle_transfer_stats}
				/>
			)}
			{serviceSummaries.length > 0 && (
				<section className="grid grid-cols-1 md:grid-cols-2 mt-4 gap-2 md:gap-4">
					{serviceSummaries.map(({ avgDelay, days, name, title, uptime }) => (
						<ServiceTrackerClient
							key={name}
							days={days}
							title={title}
							uptime={uptime}
							avgDelay={avgDelay}
						/>
					))}
				</section>
			)}
		</div>
	);
}

export default ServiceTracker;
