import { useEffect, useRef, useState } from 'react'
import LoadingScreen from './LoadingScreen'

/**
 * US state dropdown + city lookup.
 *
 * The state list is the 50 states + DC, hardcoded — it never
 * changes. The value stored is the 2-letter code, which is what
 * public.driver_profiles.state holds (migration 0001 constrains it
 * to 2 characters).
 *
 * Cities come from CountriesNow (free, no key): a GET to
 * /api/v0.1/countries/state/cities/q with the country and the
 * state NAME. Verified live 2026-12-04: Illinois returned 855
 * cities, Texas 1,277 (Houston, Austin, Dallas present), Vermont
 * 96 (Burlington present). Results are cached per state so
 * switching back does not re-fetch.
 *
 * The city field is a text input with a <datalist>: typing filters
 * the list, and when the list cannot be loaded (no state picked yet,
 * or the API request fails) the field stays a plain free-text input
 * — the form is never blocked by the lookup. Changing the state
 * clears the city, since a city belongs to its state.
 */

export interface UsState {
  code: string
  name: string
}

export const US_STATES: UsState[] = [
  { code: 'AL', name: 'Alabama' },
  { code: 'AK', name: 'Alaska' },
  { code: 'AZ', name: 'Arizona' },
  { code: 'AR', name: 'Arkansas' },
  { code: 'CA', name: 'California' },
  { code: 'CO', name: 'Colorado' },
  { code: 'CT', name: 'Connecticut' },
  { code: 'DE', name: 'Delaware' },
  { code: 'DC', name: 'District of Columbia' },
  { code: 'FL', name: 'Florida' },
  { code: 'GA', name: 'Georgia' },
  { code: 'HI', name: 'Hawaii' },
  { code: 'ID', name: 'Idaho' },
  { code: 'IL', name: 'Illinois' },
  { code: 'IN', name: 'Indiana' },
  { code: 'IA', name: 'Iowa' },
  { code: 'KS', name: 'Kansas' },
  { code: 'KY', name: 'Kentucky' },
  { code: 'LA', name: 'Louisiana' },
  { code: 'ME', name: 'Maine' },
  { code: 'MD', name: 'Maryland' },
  { code: 'MA', name: 'Massachusetts' },
  { code: 'MI', name: 'Michigan' },
  { code: 'MN', name: 'Minnesota' },
  { code: 'MS', name: 'Mississippi' },
  { code: 'MO', name: 'Missouri' },
  { code: 'MT', name: 'Montana' },
  { code: 'NE', name: 'Nebraska' },
  { code: 'NV', name: 'Nevada' },
  { code: 'NH', name: 'New Hampshire' },
  { code: 'NJ', name: 'New Jersey' },
  { code: 'NM', name: 'New Mexico' },
  { code: 'NY', name: 'New York' },
  { code: 'NC', name: 'North Carolina' },
  { code: 'ND', name: 'North Dakota' },
  { code: 'OH', name: 'Ohio' },
  { code: 'OK', name: 'Oklahoma' },
  { code: 'OR', name: 'Oregon' },
  { code: 'PA', name: 'Pennsylvania' },
  { code: 'RI', name: 'Rhode Island' },
  { code: 'SC', name: 'South Carolina' },
  { code: 'SD', name: 'South Dakota' },
  { code: 'TN', name: 'Tennessee' },
  { code: 'TX', name: 'Texas' },
  { code: 'UT', name: 'Utah' },
  { code: 'VT', name: 'Vermont' },
  { code: 'VA', name: 'Virginia' },
  { code: 'WA', name: 'Washington' },
  { code: 'WV', name: 'West Virginia' },
  { code: 'WI', name: 'Wisconsin' },
  { code: 'WY', name: 'Wyoming' },
]

const STATE_NAME_BY_CODE = new Map(
  US_STATES.map((s) => [s.code, s.name]),
)

const citiesCache = new Map<string, string[]>()

export async function fetchCitiesForState(
  stateCode: string,
): Promise<string[]> {
  const stateName = STATE_NAME_BY_CODE.get(stateCode)
  if (!stateName) throw new Error('Unknown state code.')
  const cached = citiesCache.get(stateCode)
  if (cached) return cached
  const url =
    'https://countriesnow.space/api/v0.1/countries/state/cities/q' +
    `?country=${encodeURIComponent('United States')}` +
    `&state=${encodeURIComponent(stateName)}`
  const res = await fetch(url)
  if (!res.ok) throw new Error(`City lookup failed (${res.status}).`)
  const data: unknown = await res.json()
  if (
    typeof data !== 'object' ||
    data === null ||
    (data as { error?: unknown }).error ||
    !Array.isArray((data as { data?: unknown }).data)
  ) {
    throw new Error('City lookup failed.')
  }
  const cities = (data as { data: string[] }).data
  citiesCache.set(stateCode, cities)
  return cities
}

interface StateCityFieldsProps {
  state: string
  city: string
  onStateChange: (state: string) => void
  onCityChange: (city: string) => void
  /** Unique prefix for the datalist id (one per form on the page). */
  idPrefix: string
  stateLabel?: string
  cityLabel?: string
  cityPlaceholder?: string
}

export default function StateCityFields({
  state,
  city,
  onStateChange,
  onCityChange,
  idPrefix,
  stateLabel = 'State',
  cityLabel = 'City',
  cityPlaceholder = 'Your city',
}: StateCityFieldsProps) {
  const [cities, setCities] = useState<string[]>([])
  const [loadingCities, setLoadingCities] = useState(false)
  const [citiesFailed, setCitiesFailed] = useState(false)
  const requestId = useRef(0)

  useEffect(() => {
    if (!state || !STATE_NAME_BY_CODE.has(state)) {
      setCities([])
      setCitiesFailed(false)
      setLoadingCities(false)
      return
    }
    const id = ++requestId.current
    setLoadingCities(true)
    setCitiesFailed(false)
    fetchCitiesForState(state)
      .then((list) => {
        if (requestId.current !== id) return
        setCities(list)
        setLoadingCities(false)
      })
      .catch(() => {
        if (requestId.current !== id) return
        // Never block the form on the lookup: the city field stays
        // a free-text input when the list cannot be loaded.
        setCities([])
        setCitiesFailed(true)
        setLoadingCities(false)
      })
  }, [state])

  const handleStateChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const code = e.target.value
    onStateChange(code)
    // A city belongs to its state: changing the state clears it.
    onCityChange('')
  }

  const datalistId = `${idPrefix}-cities`

  return (
    <>
      <label className="field">
        <span>{stateLabel}</span>
        <select value={state} onChange={handleStateChange}>
          <option value="">Select a state</option>
          {US_STATES.map((s) => (
            <option key={s.code} value={s.code}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>{cityLabel}</span>
        <input
          list={datalistId}
          placeholder={cityPlaceholder}
          value={city}
          onChange={(e) => onCityChange(e.target.value)}
          autoComplete="off"
        />
      </label>
      {cities.length > 0 && (
        <datalist id={datalistId}>
          {cities.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      )}
      {loadingCities && <p className="field-hint"><LoadingScreen size="sm" /></p>}
      {citiesFailed && (
        <p className="field-hint">
          Could not load the city list — type your city.
        </p>
      )}
    </>
  )
}
