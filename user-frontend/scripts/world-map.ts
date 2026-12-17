import { type GeoGeometryObjects, geoNaturalEarth1, geoPath } from "d3-geo";
import { geoJsonString } from "../src/lib/geo-json-string";
import { countryCoordinates } from "../src/lib/geo-limit";

// Project once during the build. The browser only needs paths and pin coordinates.
export function projectWorld() {
	const features = JSON.parse(geoJsonString).features as Array<{
		properties: { iso_a2_eh: string };
		geometry: GeoGeometryObjects;
	}>;
	const land = features.filter((f) => f.properties.iso_a2_eh !== "AQ");
	const projection = geoNaturalEarth1().fitExtent(
		[
			[5, 8],
			[795, 390],
		],
		{
			type: "GeometryCollection",
			geometries: land.map((f) => f.geometry),
		},
	);
	const path = geoPath(projection).digits(1);
	const world = land.map(({ properties, geometry }) => {
		const iso = properties.iso_a2_eh;
		return {
			code: iso === "TW" ? "CN" : iso === "-99" ? "" : iso,
			d: path(geometry) || "",
			point: path.centroid(geometry),
		};
	});
	const centers = new Map(
		world.filter((f) => f.code).map((f) => [f.code, f.point]),
	);
	for (const [iso, c] of Object.entries(countryCoordinates)) {
		const point = projection([c.lng, c.lat]);
		if (point) centers.set(iso, point);
	}
	return { world, centers: Array.from(centers) };
}
