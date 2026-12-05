import { useEffect, useRef, useState } from 'react';
import { getConditions } from '../services/conditions.service';
import { getSpotConditions, getSpots } from '../services/spots.service';
import { getWriteup } from '../services/writeup.service';
import type { ConditionsResponse } from '../types/conditions';
import type { SpotConditionsResponse, SpotsResponse } from '../types/spots';
import type { WriteupResponse } from '../types/writeup';
import WriteupPanel from './WriteupPanel';
import { toCompass } from '../utils/direction';
import { toRatingBands } from '../utils/rating-bands';
import RatingCaption from './RatingCaption';
import SpotsMap from './SpotsMap';
import TideChart from './TideChart';
import StationMap from './StationMap';
import SwellCaption from './SwellCaption';
import SwellForecastCaption from './SwellForecastCaption';

const MS_PER_HOUR = 60 * 60 * 1000;

// Hardcoded starting point while the zip form is commented out: Narragansett Town Beach.
const STARTING_ZIP = "02882";
const STARTING_SPOT_ID = "narragansett-town-beach";

// The forecast hour containing `timestamp`, or undefined if the forecast doesn't cover it.
// Generic, so it works for both wind and swell forecasts (anything with an hourly `time`).
// Comparing as numbers avoids "…:00Z" vs "…:00.000Z" string differences.
function findHourAt<T extends { time: string }>(forecast: T[], timestamp: number): T | undefined {
  const hourStart = Math.floor(timestamp / MS_PER_HOUR) * MS_PER_HOUR;
  return forecast.find((hour) => Date.parse(hour.time) === hourStart);
}

// Owns the conditions data for the page: the form reports a zip code up,
// and results (the tide chart, later swell and wind) render below it.
function ConditionsReport() {
  const [errorMessage, setErrorMessage] = useState("");
  // true from the start: the startup effect loads STARTING_ZIP straight away.
  const [isLoading, setIsLoading] = useState(true);
  // Spots near the searched zip, when there are any. Otherwise `response` holds the zip-based
  // conditions (the fallback for zips with no spots defined yet).
  const [spotsResponse, setSpotsResponse] = useState<SpotsResponse | null>(null);
  // The region's weekly outlook, shown above the spots. null until loaded, or if it couldn't be.
  const [writeupResponse, setWriteupResponse] = useState<WriteupResponse | null>(null);
  // These three start as handleSpotSelect(STARTING_SPOT_ID) would set them, since the effect loads it.
  const [selectedSpotId, setSelectedSpotId] = useState<string | null>(STARTING_SPOT_ID);
  // Conditions for the selected spot, once loaded.
  const [spotConditions, setSpotConditions] = useState<SpotConditionsResponse | null>(null);
  const [isSpotLoading, setIsSpotLoading] = useState(true);
  // The spot whose conditions we're waiting for. If the user clicks another spot before the first
  // request finishes, the first answer must be ignored, or it could overwrite the second.
  // A ref (not state) because changing it shouldn't re-render anything; it's only read in handlers.
  const latestSpotRequest = useRef<string | null>(STARTING_SPOT_ID);
  const [response, setResponse] = useState<ConditionsResponse | null>(null);
  // The time under the cursor on the tide chart (ms since 1970), or null when not hovering.
  // It lives here, in the parent, because siblings use it: TideChart sets it; StationMap and
  // SwellForecastCaption read it.
  // This is called "lifting state up".
  const [hoveredTime, setHoveredTime] = useState<number | null>(null);
  // When the response arrived, used as "now" for the current-hour wind. Rendering must be pure
  // (same state in, same output), so Date.now() is called here in the event handler, not during render.
  const [loadedAt, setLoadedAt] = useState(0);

  // Clears the previous search, then loads the new one. Called by the zip form.
  // Commented out along with <ZipCodeForm> below (unused code fails the build); restore both together.
  // async function handleZipCodeSubmit(zipCode: string) {
  //   setErrorMessage("");
  //   setHoveredTime(null);
  //   setSelectedSpotId(null);
  //   setSpotConditions(null);
  //   setIsSpotLoading(false);
  //   latestSpotRequest.current = null;
  //   setIsLoading(true);
  //   await loadSpots(zipCode);
  // }

  // Fetches the spots (or the zip report) and stores the answer. It only sets state after its `await`,
  // so the startup effect below can call it directly (see there).
  async function loadSpots(zipCode: string) {
    // Start the write-up request now, alongside the spots, rather than waiting for the spots first.
    // A failure only hides the panel (logged, resolved as null), so it never breaks the spots.
    const writeupRequest = getWriteup().catch((error: unknown) => {
      console.error(error);
      return null;
    });
    try {
      const spots = await getSpots(zipCode);
      if (spots.status === 'ok' && spots.spots.length > 0) {
        // Spots nearby: show them and let the user pick one.
        setSpotsResponse(spots);
        setWriteupResponse(await writeupRequest);
        setResponse(null);
      } else {
        // Unknown zip, or no spots defined near it yet: fall back to the zip-based report,
        // which also produces the "Unknown zip code" message. The write-up is about the spots, so it's hidden.
        setSpotsResponse(null);
        setWriteupResponse(null);
        setResponse(await getConditions(zipCode));
        setLoadedAt(Date.now());
      }
    } catch (error) {
      console.error(error);
      setSpotsResponse(null);
      setWriteupResponse(null);
      setResponse(null);
      setErrorMessage("Error loading conditions");
    } finally {
      setIsLoading(false);
    }
  }

  async function handleSpotSelect(spotId: string) {
    if (spotId === selectedSpotId) {
      return; // already showing (or loading) this spot
    }
    setSelectedSpotId(spotId);
    setHoveredTime(null);
    setErrorMessage("");
    setIsSpotLoading(true);
    latestSpotRequest.current = spotId;
    await loadSpotConditions(spotId);
  }

  // Fetches one spot's conditions and stores them, unless another spot was picked meanwhile.
  // Like loadSpots, it only sets state after its `await`.
  async function loadSpotConditions(spotId: string) {
    try {
      const conditions = await getSpotConditions(spotId);
      if (latestSpotRequest.current !== spotId) {
        return; // the user picked another spot meanwhile; that request will set the state
      }
      setSpotConditions(conditions);
      setLoadedAt(Date.now());
    } catch (error) {
      if (latestSpotRequest.current !== spotId) {
        return;
      }
      console.error(error);
      setSpotConditions(null);
      setErrorMessage("Error loading conditions for this spot");
    } finally {
      if (latestSpotRequest.current === spotId) {
        setIsSpotLoading(false);
      }
    }
  }

  // Load the starting zip and spot once, when the page first appears.
  // An effect, not code in the render body: rendering must only describe the page, and React may render
  // more than once, so fetches started there could repeat (or loop, if a request fails).
  // It calls the loaders, not the handlers: the state starts out as the handlers would set it (see the
  // useState calls), and an effect shouldn't set state before its requests answer (extra renders).
  // The empty [] means "run once, after the first render". In dev, StrictMode runs it twice on purpose;
  // that just fetches twice, and the second answers replace the first with the same data.
  useEffect(() => {
    // The rule can't tell that both loaders `await` before setting any state, and flags them anyway
    // (even a minimal "await, then setState" function trips it). So it's off for this line only.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadSpots(STARTING_ZIP);
    void loadSpotConditions(STARTING_SPOT_ID);
  }, []);

  // Decide what to show under the form. `station` is only set when status
  // is 'ok', so checking it also narrows away the null for TypeScript.
  let result = null;
  if (spotsResponse?.zipLocation) {
    const selectedSpot = spotsResponse.spots.find((spot) => spot.id === selectedSpotId);
    // Only use conditions that belong to the selected spot (not the previous one while the next loads).
    const conditions = spotConditions && spotConditions.spot.id === selectedSpotId ? spotConditions : null;
    // Times are shown in the tide station's zone; without a station, fall back to the browser's.
    const timeZone = conditions?.station?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const displayTime = hoveredTime ?? loadedAt;
    const wind = conditions ? findHourAt(conditions.windForecast, displayTime) : undefined;
    const swellForecast = conditions ? findHourAt(conditions.swellForecast, displayTime) : undefined;
    const rating = conditions ? findHourAt(conditions.ratings, displayTime) : undefined;

    let subtitle = "Select a spot to see its conditions";
    if (selectedSpot) {
      const details = `${selectedSpot.breakType} break, faces ${toCompass(selectedSpot.facingDeg)} (${selectedSpot.facingDeg}°)`;
      subtitle = isSpotLoading ? `${details} · loading conditions…` : details;
    }

    // Each slot below is always present (as an element or `false`), so adding the chart doesn't shift
    // the map's position among its siblings: React keeps the same map instead of rebuilding it.
    result = (
      <section className="card">
        <h2 className="station-name">{selectedSpot ? selectedSpot.name : `Surf spots near ${spotsResponse.zipCode}`}</h2>
        <p className="station-distance">{subtitle}</p>
        {conditions && <SwellCaption buoy={conditions.buoy} reading={conditions.swell} timeZone={timeZone} />}
        {conditions && conditions.tideLevels.length > 0 && (
          <TideChart
            tideLevels={conditions.tideLevels}
            timeZone={timeZone}
            onHoverTimeChange={setHoveredTime}
            ratingBands={toRatingBands(conditions.ratings)}
            swellForecast={conditions.swellForecast}
          />
        )}
        {conditions && <RatingCaption rating={rating} isCurrent={hoveredTime === null} timeZone={timeZone} />}
        {conditions && (
          <SwellForecastCaption forecast={swellForecast} isCurrent={hoveredTime === null} timeZone={timeZone} />
        )}
        <SpotsMap
          key={spotsResponse.zipCode}
          zipCode={spotsResponse.zipCode}
          zipLocation={spotsResponse.zipLocation}
          spots={spotsResponse.spots}
          selectedSpotId={selectedSpotId}
          onSelect={handleSpotSelect}
          wind={wind}
          isCurrentWind={hoveredTime === null}
          timeZone={timeZone}
        />
      </section>
    );
  } else if (response?.status === 'ok' && response.station && response.zipLocation) {
    const { station, stationDistanceMiles, zipLocation, zipCode } = response;
    // Not hovering: show the current hour, so the map and captions are useful without the mouse.
    const displayTime = hoveredTime ?? loadedAt;
    const wind = findHourAt(response.windForecast, displayTime);
    const swellForecast = findHourAt(response.swellForecast, displayTime);
    result = (
      <section className="card">
        <h2 className="station-name">{station.name}, {station.state}</h2>
        <p className="station-distance">{stationDistanceMiles} mi from {zipCode}</p>
        <TideChart
          tideLevels={response.tideLevels}
          timeZone={station.timeZone}
          onHoverTimeChange={setHoveredTime}
          swellForecast={response.swellForecast}
        />
        {/* The buoy's latest measurement sits with the chart; the hover-driven forecast stays under the map. */}
        <SwellCaption buoy={response.buoy} reading={response.swell} timeZone={station.timeZone} />
        <SwellForecastCaption forecast={swellForecast} isCurrent={hoveredTime === null} timeZone={station.timeZone} />
        {/* key: a new zip code remounts the map so it re-centers on the new points. */}
        <StationMap
          key={zipCode}
          zipCode={zipCode}
          zipLocation={zipLocation}
          stationName={station.name}
          stationLocation={{ lat: station.lat, lng: station.lng }}
          buoy={response.buoy}
          wind={wind}
          isCurrentWind={hoveredTime === null}
          timeZone={station.timeZone}
        />
      </section>
    );
  } else if (response) {
    result = <p className="card">{response.message}</p>;
  }

  // The outlook sits above the spots card, as its own sibling, so showing it doesn't rebuild the map.
  let writeupPanel = null;
  if (spotsResponse && writeupResponse?.status === 'ok') {
    const spotNames = new Map(spotsResponse.spots.map((spot) => [spot.id, spot.name]));
    writeupPanel = (
      <WriteupPanel
        region={writeupResponse.region}
        generatedAt={writeupResponse.generatedAt}
        writeup={writeupResponse.writeup}
        spotNames={spotNames}
        // Only spots in this search's list can be selected (they're the ones on the map).
        onSelectSpot={(spotId) => {
          if (spotNames.has(spotId)) {
            void handleSpotSelect(spotId);
          }
        }}
      />
    );
  }

  return (
    <>
      {/* <ZipCodeForm isLoading={isLoading} onSubmit={handleZipCodeSubmit} /> */}
      {errorMessage && <p className="form-error">{errorMessage}</p>}
      {isLoading && <p className="card">Loading spots…</p>}
      {result}
      {writeupPanel}
    </>
  )
}

export default ConditionsReport
