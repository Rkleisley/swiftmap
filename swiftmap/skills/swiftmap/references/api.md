# swiftmap API reference (Python)

Signatures of the public `Map` methods and module functions, generated from the installed package by `scripts/generate_skill_api.py`.
Full parameter docs: `help(Map.<method>)`. Every `add_*` and `configure_*` returns the map, so calls chain.

## Construct

- `Map(center: Optional[List[float]] = None, zoom: Optional[int] = None, show_legend: bool = False, show_logo: bool = False, show_click_coordinates: bool = False, show_scale: bool = False, height: Optional[str] = None, crs: str = 'EPSG:3857', auto_sync: bool = True, no_wrap: bool = False, wrap_lon: float = 180, **kwargs)`  
  The map widget. No `center`/`zoom` means the view fits the data.

## Add layers

- `m.add_circle_markers(data: Any, lat_col: Optional[str] = None, lon_col: Optional[str] = None, geohash_col: Optional[str] = None, geohash_base: Optional[int] = None, coord_order: str = 'auto', radius: int = 10, name: Optional[str] = None, layer_group: Optional[str] = None, group_multi_select: Optional[bool] = None, cluster: bool = False, cluster_radius: int = 60, cluster_max_zoom: Optional[int] = None, **kwargs)`  
  Adds hardware-accelerated WebGL circle point markers to the map.
- `m.add_markers(data: Any, lat_col: Optional[str] = None, lon_col: Optional[str] = None, geohash_col: Optional[str] = None, geohash_base: Optional[int] = None, coord_order: str = 'auto', name: Optional[str] = None, layer_group: Optional[str] = None, group_multi_select: Optional[bool] = None, cluster: bool = False, cluster_radius: int = 60, cluster_max_zoom: Optional[int] = None, **kwargs)`  
  Adds hardware-accelerated WebGL pin icon markers to the map.
- `m.add_line(data: Any, lat_col: Optional[str] = None, lon_col: Optional[str] = None, line_id_col: Optional[str] = None, order_col: Optional[str] = None, coord_order: str = 'auto', arrows: Any = False, arrow_spacing: Any = None, arrow_color: Optional[str] = None, arrow_style: Optional[str] = None, dash: Any = None, curve: Any = None, bend: Optional[float] = None, wrap_lon: Optional[float] = None, from_lat_col: Optional[str] = None, from_lon_col: Optional[str] = None, to_lat_col: Optional[str] = None, to_lon_col: Optional[str] = None, name: Optional[str] = None, layer_group: Optional[str] = None, group_multi_select: Optional[bool] = None, properties: Optional[Dict[str, Any]] = None, **kwargs)`  
  Adds hardware-accelerated WebGL polyline layer(s) to the map.
- `m.add_polyline(...)`: alias of `add_line`, same signature.
- `m.add_arc(data: Any, from_lat_col: Optional[str] = None, from_lon_col: Optional[str] = None, to_lat_col: Optional[str] = None, to_lon_col: Optional[str] = None, curve: Optional[str] = None, bend: Optional[float] = None, **kwargs)`  
  Adds curved lines between places: sea and air routes, flows, connections.
- `m.add_polygon(data: Any, lat_col: Optional[str] = None, lon_col: Optional[str] = None, shape_id_col: Optional[str] = None, order_col: Optional[str] = None, coord_order: str = 'auto', geohash_col: Optional[str] = None, geohash_base: Optional[int] = None, wrap_lon: Optional[float] = None, name: Optional[str] = None, layer_group: Optional[str] = None, group_multi_select: Optional[bool] = None, properties: Optional[Dict[str, Any]] = None, **kwargs)`  
  Adds hardware-accelerated WebGL polygon shape layer(s) to the map.
- `m.add_polygons(...)`: alias of `add_polygon`, same signature.
- `m.add_shape(...)`: alias of `add_polygon`, same signature.
- `m.add_shapes(...)`: alias of `add_polygon`, same signature.
- `m.add_circle(location: List[float], radius: float, name: Optional[str] = None, layer_group: Optional[str] = None, group_multi_select: Optional[bool] = None, properties: Optional[Dict[str, Any]] = None, **kwargs)`  
  Adds a geodesic circle shape layer specified by a center point and physical radius in meters.
- `m.add_collection(data: Any, name: Optional[str] = None, layer_group: Optional[str] = None, group_multi_select: Optional[bool] = None, point_type: str = 'circle_markers', **kwargs)`  
  Plots every geometry in a mixed collection, adding one layer per geometry kind present.
- `m.add_geojson(...)`: alias of `add_collection`, same signature.
- `m.add_geostructures(...)`: alias of `add_collection`, same signature.
- `m.add_heatmap(data: Any, weight_col: Optional[str] = None, cells: str = 'blobs', auto_normalize: bool = True, resolution: Optional[int] = None, length: Optional[int] = None, base: Optional[int] = None, radius: Optional[int] = None, colormap: Any = None, max_intensity: Optional[float] = None, vmin: Optional[float] = None, vmax: Optional[float] = None, opacity: Optional[float] = None, name: Optional[str] = None, layer_group: Optional[str] = None, group_multi_select: Optional[bool] = None, visible: bool = True, lat_col: Optional[str] = None, lon_col: Optional[str] = None, coord_order: str = 'auto', **kwargs)`  
  Adds a density heatmap: point weights summed into cells, colour from sums.
- `m.add_basemap(name: str, layer_group: str = 'Basemaps', group_multi_select: Optional[bool] = None, visible: bool = False, wms_layers: Optional[str] = None, **kwargs)`  
  Adds a tile or WMS basemap configuration layer to the map.
- `m.add_imagery(source: Union[str, Path], name: Optional[str] = None, layer_group: str = 'Imagery', visible: bool = True, opacity: float = 1.0, colormap: Optional[str] = None, vmin: Optional[float] = None, vmax: Optional[float] = None, max_size: int = 2048, resampling: str = 'bilinear', **kwargs)`  
  Adds a georeferenced raster -- a GeoTIFF, a COG, anything GDAL reads -- as
- `m.add_child(child: Any, name: Optional[str] = None, layer_group: Optional[str] = None, group_multi_select: Optional[bool] = None)`  
  Adds a raw layer configuration dictionary or `LayerConfig` object directly to `map.layers`.
- `m.add_layer(layer: Any)`  
  Compatibility wrapper for standard Leaflet `add_layer(layer)` syntax.
- `m.list_basemaps(search: Optional[str] = None) -> List[str]`  
  Names `add_basemap` accepts: the presets, the WMS_PROVIDERS registry, and

## Find and act on layers

- `m.find_layers(target: Any = None, **criteria) -> List[Any]`  
  Returns every layer matching the given criteria, looking inside groups.
- `m.get_layer(identifier: Union[str, Any], name: Optional[str] = None) -> Optional[LayerConfig]`  
  Finds and returns a LayerConfig object matching by ID, name, or (layer_group, name).
- `m.bounds_of(target: Any = None, **criteria) -> Optional[List[List[float]]]`  
  Returns the bounding box enclosing every matching layer, or None if none match.
- `m.fit_bounds(bounds: Optional[List[List[float]]], zoom_offset: int = 0, max_zoom: Optional[int] = None, padding: Optional[int] = None)`  
  Moves the map viewport to enclose `bounds`.
- `m.select(target: Any = None, *, scope: Optional[str] = None, zoom: bool = False, zoom_offset: int = 0, max_zoom: Optional[int] = None, padding: Optional[int] = None, where: Optional[Dict[str, Any]] = None, **criteria)`  
  Shows only the matching layers -- or, with `where`, only the matching features
- `m.show(target: Any = None, where: Optional[Dict[str, Any]] = None, **criteria)`  
  Shows every layer matching the criteria, every feature of it. The inverse of
- `m.hide(target: Any = None, where: Optional[Dict[str, Any]] = None, **criteria)`  
  Hides every layer matching the criteria, including layers inside a collection --
- `m.highlight(target: Any = None, *, markers: Optional[Dict[str, Any]] = None, lines: Optional[Dict[str, Any]] = None, polygons: Optional[Dict[str, Any]] = None, **options)`  
  Restyles whole layers to mark them as selected, leaving their own styling intact.
- `m.set_feature_styles(target: Any = None, overrides: Optional[Dict[int, Any]] = None, **criteria)`  
  Overrides the style of individual features within the matching layers.
- `m.set_layer_visibility(identifier: Union[str, Any], visible: bool, name: Optional[str] = None)`  
  Sets the visibility of a layer and synchronizes the change to the client widget.
- `m.set_layers_visibility(visibility_map: Dict[Any, bool])`  
  Sets visibility states for multiple layers at once in a single atomic transaction.
- `m.update_layer(identifier: Union[str, Any], name: Optional[str] = None, *, data: Any = None, append: bool = False, **kwargs)`  
  Updates an existing layer in place: its attributes, or with `data=`, its data.
- `m.remove_layer(name_or_id: Any)`  
  Removes a single layer from the map by name or ID.
- `m.remove_layers(identifiers: List[Any])`  
  Removes multiple layers from the map by layer name or ID in a single atomic transaction.
- `m.clicked_feature() -> Optional[Dict[str, Any]]`  
  The feature the user last clicked, with its own row of properties.

## Controls and marginalia

- `m.configure_layers_control(*, collapsed: Optional[bool] = None, position: Optional[str] = None)`  
  Configures the Layers Control, the panel of layer and folder toggles. Only the
- `m.configure_group(group_name: str, **kwargs)`  
  Configures properties and UI controls for a layer group folder in the sidebar.
- `m.configure_legend(*, title: Optional[str] = None, position: Optional[str] = None, auto: Optional[bool] = None, scope: Optional[str] = None, dim_hidden: Optional[bool] = None, collapsed: Optional[bool] = None, show: Optional[bool] = None)`  
  Configures the legend overlay. Only the options given change.
- `m.legend_add(label: str, *, group: Optional[str] = None, shape: Optional[str] = None, color: Optional[str] = None, fill_color: Optional[str] = None, colormap: Optional[str] = None, vmin: Optional[float] = None, vmax: Optional[float] = None, color_bins: Optional[List[float]] = None, categories: Any = None, layer: Optional[str] = None)`  
  Adds a manual legend entry -- the freedom hatch when derivation misses.
- `m.legend_remove(target: Optional[str] = None, *, group: Optional[str] = None, id: Optional[str] = None)`  
  Suppresses legend entries matching the criteria -- derived or manual.
- `m.legend_clear()`  
  Drops every manual entry and suppression; display options are kept.
- `m.configure_scale(*, show: Optional[bool] = None, units: Optional[str] = None, position: Optional[str] = None, max_width: Optional[int] = None)`  
  Configures the scale bar. Only the options given change.
- `m.configure_logo(company: Any = None, parent_company: Any = None, *, position: Optional[str] = None, height: Optional[int] = None, show: Optional[bool] = None)`  
  Configures the logo card -- your branding, two slots. Only the options given
- `m.configure_draw(*, show: Optional[bool] = None, tools: Optional[List[str]] = None, position: Optional[str] = None)`  
  Configures the draw/AOI toolbar. Only the options given change.
- `m.clear_drawings()`  
  Removes everything drawn with the AOI tools, here and on the map.

## Time

- `m.make_time_layer(target: Any = None, *, time_field: Optional[str] = None, time_end_field: Optional[str] = None, period: Optional[str] = None, duration: Optional[str] = 'period', fade: bool = False, keep_field: bool = False, reference_time: Any = None, **criteria)`  
  Animates the matching layers along the time their features already carry.
- `m.configure_time(**options)`  
  Configures the shared time slider.
- `m.clear_time_layer(target: Any = None, **criteria)`  
  Stops animating the matching layers; with no target, every time layer on the map.

## Sync and export

- `m.batch()`  
  Context manager batching multiple map mutations into a single sync message.
- `m.sync()`  
  Manually triggers a map state synchronization and forces a WebGL re-render on the frontend.
- `m.resync()`  
  Pushes the complete map state to the client, replacing whatever it currently holds.
- `m.to_html(title: str = 'SwiftMap', bridge: Any = False) -> str`  
  Renders the map as one self-contained HTML document, returned as a string.
- `m.save(path: Any, title: Optional[str] = None, bridge: Any = False)`  
  Writes the map to `path` as a self-contained static HTML file.

## Synced traits

Read them, observe them with `m.observe(fn, names=...)`, and assign the writable ones.

- Viewport: `center` ([lat, lon]), `zoom`, `height`, `crs`
- Clicks: `click_seq` (bumps every click), `clicked_layer_id`, `selected_index`, `clicked_latlng`
- Drawing: `drawings` (GeoJSON features), `draw_seq`
- Time: `time_current` (epoch ms)
- Toggles: `show_legend`, `show_scale`, `show_logo`, `show_draw`, `show_click_coordinates`
- `auto_sync` (default True; set False and call `m.sync()` to push manually)

## Module functions

- `swiftmap.hexbin(data: Any, resolution: int, lat_col: Optional[str] = None, lon_col: Optional[str] = None, coord_order: str = 'auto')`  
  Bins point data into H3 cells and returns a table of `h3` and `count` columns.
- `swiftmap.geohash_bin(data: Any, length: int, base: int, lat_col: Optional[str] = None, lon_col: Optional[str] = None, coord_order: str = 'auto')`  
  Bins point data into Niemeyer geohash cells: a `geohash` + `count` table.
- `swiftmap.read_mvt(url: str, bounds, zoom: int, layers: Optional[List[str]] = None, headers: Optional[Dict[str, str]] = None)`  
  Reads the vector tiles covering `bounds` at `zoom` into a table.
- `swiftmap.read_wfs(url: str, layer: Union[str, List[str], NoneType] = None, bounds=None, max_features: int = 100000, headers: Optional[Dict[str, str]] = None, params: Optional[Dict[str, str]] = None)`  
  Reads a WFS feature layer into a table, complete or not at all.
- `swiftmap.register_colormap(name: str, source: Any, kind: str = 'ramp') -> None`  
  Registers a colormap under a name, from any form `colormap=` accepts -- a list of

Hosts: `swiftmap.shiny.map_effect(source, *, event=None, batch=True, ignore_none=True, ignore_init=False)`, `swiftmap.shiny.resolve_map(source)`, `swiftmap.streamlit.st_swiftmap(m, key=None, height=None)`.
