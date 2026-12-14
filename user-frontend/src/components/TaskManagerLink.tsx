import { ChartBarSquareIcon } from "@heroicons/react/20/solid";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { fetchLoginUser } from "@/lib/nezha-api";

export default function TaskManagerLink({ serverId }: { serverId: number }) {
	const { t } = useTranslation();
	// Header refreshes the session. Cards only subscribe to its cached result.
	const { data, isError } = useQuery({
		queryKey: ["login-user"],
		queryFn: fetchLoginUser,
		enabled: false,
	});

	if (isError || !data?.data?.id || !document.cookie) return null;

	return (
		<a
			href={`/dashboard/server/${serverId}/task-manager`}
			onClick={(event) => event.stopPropagation()}
			className="inline-flex min-h-6 w-fit items-center gap-1 rounded text-xs font-medium text-sky-700 hover:underline dark:text-sky-400"
		>
			<ChartBarSquareIcon aria-hidden="true" className="size-3.5 shrink-0" />
			{t("taskManager")}
		</a>
	);
}
