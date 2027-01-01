// The classic scripts the new interface shares with the current one, as module exports. No other
// module reads their globals. The aliases keep each name unbound here, so it resolves to the global.
const i18n = [t, tMessage, setInterface, localise, localiseMarker, pickLanguage, english, fold, searchRank];
const [_t, _tMessage, _setInterface, _localise, _localiseMarker, _pickLanguage, _english, _fold, _searchRank] = i18n;
export {
  _t as t, _tMessage as tMessage, _setInterface as setInterface, _localise as localise,
  _localiseMarker as localiseMarker, _pickLanguage as pickLanguage, _english as english, _fold as fold,
  _searchRank as searchRank,
};

const look = [THEMES, THEME_KEY, savedTheme, applyTheme, ICONS, ICON_DOT];
const [_THEMES, _THEME_KEY, _savedTheme, _applyTheme, _ICONS, _ICON_DOT] = look;
export {
  _THEMES as THEMES, _THEME_KEY as THEME_KEY, _savedTheme as savedTheme, _applyTheme as applyTheme,
  _ICONS as ICONS, _ICON_DOT as ICON_DOT,
};

const where = [WHERE_LIMIT, WHERE_COLOURS, freeWhereColour, addWhere, removeWhere, whereGroups, whereGroupShown,
  whereHidden, whereInPolygon, whereInArea, whereRegionAt, whereInHiddenRegion, wherePointTime, whereLatLng,
  whereDots, whereDotCount, whereAreas, whereSpots, nearestWherePoint, wherePopupHabitat, whereHeatPoints,
  WHERE_HEAT_STOPS, WHERE_HEAT_MAX_ALPHA, whereHexRgb, whereHeatLookup, whereHeatReference, whereIcon];
const [_WHERE_LIMIT, _WHERE_COLOURS, _freeWhereColour, _addWhere, _removeWhere, _whereGroups, _whereGroupShown,
  _whereHidden, _whereInPolygon, _whereInArea, _whereRegionAt, _whereInHiddenRegion, _wherePointTime, _whereLatLng,
  _whereDots, _whereDotCount, _whereAreas, _whereSpots, _nearestWherePoint, _wherePopupHabitat, _whereHeatPoints,
  _WHERE_HEAT_STOPS, _WHERE_HEAT_MAX_ALPHA, _whereHexRgb, _whereHeatLookup, _whereHeatReference, _whereIcon] = where;
export {
  _WHERE_LIMIT as WHERE_LIMIT, _WHERE_COLOURS as WHERE_COLOURS, _freeWhereColour as freeWhereColour,
  _addWhere as addWhere, _removeWhere as removeWhere, _whereGroups as whereGroups,
  _whereGroupShown as whereGroupShown, _whereHidden as whereHidden, _whereInPolygon as whereInPolygon,
  _whereInArea as whereInArea, _whereRegionAt as whereRegionAt, _whereInHiddenRegion as whereInHiddenRegion,
  _wherePointTime as wherePointTime, _whereLatLng as whereLatLng, _whereDots as whereDots,
  _whereDotCount as whereDotCount, _whereAreas as whereAreas, _whereSpots as whereSpots,
  _nearestWherePoint as nearestWherePoint, _wherePopupHabitat as wherePopupHabitat,
  _whereHeatPoints as whereHeatPoints, _WHERE_HEAT_STOPS as WHERE_HEAT_STOPS,
  _WHERE_HEAT_MAX_ALPHA as WHERE_HEAT_MAX_ALPHA, _whereHexRgb as whereHexRgb,
  _whereHeatLookup as whereHeatLookup, _whereHeatReference as whereHeatReference, _whereIcon as whereIcon,
};

const guide = [guideLabel, guideDeliveredCount, guideSetDelivered, guideGroupNeeds, guideWithSave, guidePeltNeeds,
  guideHeld, inventoryFilter];
const [_guideLabel, _guideDeliveredCount, _guideSetDelivered, _guideGroupNeeds, _guideWithSave, _guidePeltNeeds,
  _guideHeld, _inventoryFilter] = guide;
export {
  _guideLabel as guideLabel, _guideDeliveredCount as guideDeliveredCount, _guideSetDelivered as guideSetDelivered,
  _guideGroupNeeds as guideGroupNeeds, _guideWithSave as guideWithSave, _guidePeltNeeds as guidePeltNeeds,
  _guideHeld as guideHeld, _inventoryFilter as inventoryFilter,
};
