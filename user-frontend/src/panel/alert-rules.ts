import { queryOptions } from "@tanstack/react-query";
import type { Saved } from "./Alerts";
import { request } from "./api";

export const alertRulesQuery = queryOptions({
	queryKey: ["rules"],
	queryFn: () => request<Saved[]>("v1/alert-rule"),
});
