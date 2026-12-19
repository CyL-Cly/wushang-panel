import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
	NezhaServerStatusFrame,
	NezhaWebsocketResponse,
} from "@/types/nezha-api";
import {
	WebSocketContext,
	type WebSocketContextType,
} from "./websocket-context";

interface WebSocketProviderProps {
	url: string;
	children: React.ReactNode;
}

type RawNezhaWebsocketResponse = Omit<
	Partial<NezhaWebsocketResponse>,
	"servers"
> & {
	servers?: unknown;
};

// 服务端每 2 秒推送一帧；超过该时长没有新帧说明连接已经静默失效
// （代理/NAT 空闲回收、休眠唤醒等），此时浏览器不会触发 onclose。
const STALL_TIMEOUT = 10000;
const RECONNECT_BASE_DELAY = 3000;
const RECONNECT_MAX_DELAY = 30000;

function normalizeWebSocketResponse(data: unknown): NezhaWebsocketResponse {
	if (!data || typeof data !== "object" || Array.isArray(data)) {
		throw new TypeError("WebSocket message must be an object");
	}

	const response = data as RawNezhaWebsocketResponse;
	if (typeof response.now !== "number" || !Number.isFinite(response.now)) {
		throw new TypeError("WebSocket message must include a finite now value");
	}

	return {
		...response,
		now: response.now,
		servers: Array.isArray(response.servers) ? response.servers : [],
	};
}

function isStatusFrame(data: unknown): data is NezhaServerStatusFrame {
	return (
		!!data &&
		typeof data === "object" &&
		(data as { type?: unknown }).type === "status"
	);
}

export const WebSocketProvider: React.FC<WebSocketProviderProps> = ({
	url,
	children,
}) => {
	const [lastData, setLastData] = useState<NezhaWebsocketResponse | null>(null);
	const [messageHistory, setMessageHistory] = useState<
		NezhaWebsocketResponse[]
	>([]);
	const [connected, setConnected] = useState(false);
	const [needReconnect, setNeedReconnect] = useState(false);
	const ws = useRef<WebSocket | null>(null);
	const reconnectTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
	const reconnectAttempts = useRef(0);
	const isConnecting = useRef(false);
	const lastMessageAt = useRef(0);

	const clearReconnectTimeout = useCallback(() => {
		if (reconnectTimeout.current) {
			clearTimeout(reconnectTimeout.current);
			reconnectTimeout.current = null;
		}
	}, []);

	// 在线状态由服务端判定：快照帧带来初始状态，状态变更帧带来后续变化。
	const applyStatusChanges = useCallback(
		(changes: NezhaServerStatusFrame["changes"]) => {
			setLastData((prev) => {
				if (!prev || !Array.isArray(changes)) return prev;
				const onlineById = new Map(changes.map((c) => [c.id, c.online]));
				let changed = false;
				const servers = prev.servers.map((server) => {
					const online = onlineById.get(server.id);
					if (online === undefined || server.online === online) {
						return server;
					}
					changed = true;
					return { ...server, online };
				});
				return changed ? { ...prev, servers } : prev;
			});
		},
		[],
	);

	const cleanup = useCallback(() => {
		clearReconnectTimeout();
		if (ws.current) {
			// 移除所有事件监听器
			ws.current.onopen = null;
			ws.current.onclose = null;
			ws.current.onmessage = null;
			ws.current.onerror = null;

			if (
				ws.current.readyState === WebSocket.OPEN ||
				ws.current.readyState === WebSocket.CONNECTING
			) {
				ws.current.close();
			}
			ws.current = null;
		}
		// 必须复位：否则被 cleanup 掐断的连接不会再触发 onclose，
		// isConnecting 会一直为 true，后续 connect() 全部被静默丢弃，
		// 页面就停在“正在连接/离线”直到用户刷新。
		isConnecting.current = false;
		setConnected(false);
	}, [clearReconnectTimeout]);

	const connect = useCallback(() => {
		if (isConnecting.current) {
			console.log("Connection already in progress");
			return;
		}

		cleanup();
		isConnecting.current = true;

		const scheduleReconnect = (delay: number) => {
			clearReconnectTimeout();
			reconnectTimeout.current = setTimeout(() => {
				reconnectTimeout.current = null;
				connect();
			}, delay);
		};

		try {
			const wsUrl = new URL(url, window.location.origin);
			wsUrl.protocol = wsUrl.protocol.replace("http", "ws");

			const socket = new WebSocket(wsUrl.toString());
			ws.current = socket;

			socket.onopen = () => {
				if (ws.current !== socket) return;
				console.log("WebSocket connected");
				setConnected(true);
				reconnectAttempts.current = 0;
				isConnecting.current = false;
				lastMessageAt.current = Date.now();
			};

			socket.onclose = () => {
				if (ws.current !== socket) return;
				console.log("WebSocket disconnected");
				setConnected(false);
				ws.current = null;
				isConnecting.current = false;

				// 指数退避但不放弃：连接断开后必须能自行恢复，
				// 否则页面会一直显示离线，只能靠刷新。
				const delay = Math.min(
					RECONNECT_MAX_DELAY,
					RECONNECT_BASE_DELAY * 2 ** Math.min(reconnectAttempts.current, 4),
				);
				reconnectAttempts.current += 1;
				scheduleReconnect(delay);
			};

			socket.onmessage = (event) => {
				if (ws.current !== socket) return;
				try {
					if (typeof event.data !== "string") {
						throw new Error("WebSocket message data must be a string");
					}

					const payload = JSON.parse(event.data);
					lastMessageAt.current = Date.now();
					if (isStatusFrame(payload)) {
						applyStatusChanges(payload.changes);
						return;
					}

					const newData = normalizeWebSocketResponse(payload);
					setLastData(newData);
					// 更新历史消息，保持最新的30条记录
					setMessageHistory((prev) => {
						const updated = [newData, ...prev];
						return updated.slice(0, 30);
					});
				} catch (error) {
					console.error("Failed to parse WebSocket message:", error);
				}
			};

			socket.onerror = (error) => {
				if (ws.current !== socket) return;
				console.error("WebSocket error:", error);
				isConnecting.current = false;
			};
		} catch (error) {
			console.error("WebSocket connection error:", error);
			isConnecting.current = false;
			scheduleReconnect(RECONNECT_BASE_DELAY);
		}
	}, [applyStatusChanges, cleanup, clearReconnectTimeout, url]);

	const reconnect = useCallback(() => {
		reconnectAttempts.current = 0;
		isConnecting.current = false;
		// 等待一个小延时确保清理完成
		cleanup();
		reconnectTimeout.current = setTimeout(() => {
			reconnectTimeout.current = null;
			connect();
		}, 1000);
	}, [cleanup, connect]);

	useEffect(() => {
		connect();

		// 添加页面卸载事件监听
		const handleBeforeUnload = () => {
			cleanup();
		};

		window.addEventListener("beforeunload", handleBeforeUnload);

		return () => {
			cleanup();
			window.removeEventListener("beforeunload", handleBeforeUnload);
		};
	}, [cleanup, connect]);

	// 静默失效检测：连接看似打开但已经收不到帧时主动重连。
	useEffect(() => {
		const timer = setInterval(() => {
			const socket = ws.current;
			if (!socket || socket.readyState !== WebSocket.OPEN) return;
			if (Date.now() - lastMessageAt.current <= STALL_TIMEOUT) return;
			console.warn("WebSocket stalled, reconnecting");
			isConnecting.current = false;
			connect();
		}, 5000);
		return () => clearInterval(timer);
	}, [connect]);

	// 网络恢复或标签页重新可见时，如果连接不在活跃状态就立刻重连。
	useEffect(() => {
		const wake = () => {
			if (document.visibilityState === "hidden") return;
			const socket = ws.current;
			if (
				socket &&
				socket.readyState !== WebSocket.CLOSED &&
				socket.readyState !== WebSocket.CLOSING
			) {
				return;
			}
			reconnectAttempts.current = 0;
			isConnecting.current = false;
			connect();
		};
		window.addEventListener("online", wake);
		document.addEventListener("visibilitychange", wake);
		return () => {
			window.removeEventListener("online", wake);
			document.removeEventListener("visibilitychange", wake);
		};
	}, [connect]);

	const contextValue: WebSocketContextType = {
		lastData,
		connected,
		messageHistory,
		reconnect,
		needReconnect,
		setNeedReconnect,
	};

	return (
		<WebSocketContext.Provider value={contextValue}>
			{children}
		</WebSocketContext.Provider>
	);
};
