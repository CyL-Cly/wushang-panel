import { useQuery } from "@tanstack/react-query";
import type React from "react";
import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BrowserRouter as Router, useLocation } from "react-router-dom";

import ErrorBoundary from "./components/ErrorBoundary";
import { useBackground } from "./hooks/use-background";
import { useTheme } from "./hooks/use-theme";
import { InjectContext } from "./lib/inject";
import { fetchSetting } from "./lib/nezha-api";

import Panel from "./panel/Panel";

const OtherRoutes = lazy(() => import("./OtherRoutes"));
const toError = (error: unknown) => {
	if (!error) return null;
	return error instanceof Error ? error : new Error(String(error));
};

const MainApp: React.FC = () => {
	const { data: settingData, error } = useQuery({
		queryKey: ["setting"],
		queryFn: () => fetchSetting(),
		refetchOnMount: true,
		refetchOnWindowFocus: true,
		retry: false,
	});
	const { pathname } = useLocation();
	const { i18n } = useTranslation();
	const { setTheme } = useTheme();
	const [isCustomCodeInjected, setIsCustomCodeInjected] = useState(false);
	const { backgroundImage: customBackgroundImage } = useBackground();
	const [mobile, setMobile] = useState(
		() => matchMedia("(max-width: 760px)").matches,
	);
	useEffect(() => {
		const media = matchMedia("(max-width: 760px)");
		const changed = () => setMobile(media.matches);
		media.addEventListener("change", changed);
		return () => media.removeEventListener("change", changed);
	}, []);

	useEffect(() => {
		if (settingData?.data?.config?.custom_code) {
			InjectContext(settingData?.data?.config?.custom_code);
			setIsCustomCodeInjected(true);
		}
	}, [settingData?.data?.config?.custom_code]);

	// 检测是否强制指定了主题颜色
	const forceTheme =
		// @ts-expect-error ForceTheme is a global variable
		(window.ForceTheme as string) !== "" ? window.ForceTheme : undefined;

	useEffect(() => {
		if (forceTheme === "dark" || forceTheme === "light") {
			setTheme(forceTheme);
		}
	}, [forceTheme, setTheme]);

	const initialBackendError = !settingData ? toError(error) : null;

	if (settingData?.data?.config?.custom_code && !isCustomCodeInjected) {
		return null;
	}

	if (
		settingData?.data?.config?.language &&
		!localStorage.getItem("language")
	) {
		i18n.changeLanguage(settingData?.data?.config?.language);
	}

	if (pathname === "/" || /^\/server\/\d+\/?$/.test(pathname))
		return (
			<ErrorBoundary>
				<Panel
					backendError={initialBackendError}
					title={settingData?.data?.config?.site_name || "Wushang"}
					background={
						(mobile && window.CustomMobileBackgroundImage) ||
						customBackgroundImage
					}
				/>
			</ErrorBoundary>
		);
	return (
		<ErrorBoundary>
			<Suspense fallback={null}>
				<OtherRoutes customBackgroundImage={customBackgroundImage} />
			</Suspense>
		</ErrorBoundary>
	);
};

// Main App wrapper with router
const App: React.FC = () => {
	return (
		<Router basename={import.meta.env.BASE_URL}>
			<MainApp />
		</Router>
	);
};

export default App;
