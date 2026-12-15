// Fixed colors per building data source — used on map tiles and in DataSummary swatches
export const SOURCE_COLORS: Record<string, string> = {
  // Overture source names
  'Google Open Buildings': '#EA4335',   // Google red
  'Microsoft ML Buildings': '#4F46E5',  // Indigo; light blue is reserved for UNHCR polygons
  'OpenStreetMap': '#7EBC6F',           // OSM green
  'esri': '#6B3FA0',                    // Esri purple
  'usgs': '#C45B28',                    // USGS brown

  // OBM source names (shorter variants of the same orgs)
  'Google': '#EA4335',
  'Microsoft': '#4F46E5',
  'OSM': '#7EBC6F',
};

export const SOURCE_COLOR_FALLBACK = '#FF7800'; // orange for unknown

// MapLibre data-driven paint expression matching source_dataset property in MVT tiles
export const SOURCE_COLOR_EXPR: any = [
  'match', ['get', 'source_dataset'],
  ...Object.entries(SOURCE_COLORS).flat(),
  SOURCE_COLOR_FALLBACK,
];
