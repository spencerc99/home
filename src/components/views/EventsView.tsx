// ABOUTME: Renders upcoming and past events in a scannable list format.
// ABOUTME: Splits events by forthcoming status, grouped by year with headers.
import type { CollectionEntry } from "astro:content";
import React, { useMemo } from "react";
import {
  isEventForthcoming,
  formatCompactDateRange,
  eventSortDate,
} from "../../utils";
import "./EventsView.scss";

interface Props {
  events: Array<CollectionEntry<"creation">>;
  upcomingOnly?: boolean;
}

function sortKey(event: Props["events"][number]): number {
  return eventSortDate(event.data.date, event.data.endDate);
}

// Groups already-sorted events by the year of their sort date, keeping the
// incoming order for both the groups and the events within them. Undated
// events go in a "TBD" group at the top.
function groupByYear(
  events: Props["events"],
): Array<{ year: string; events: Props["events"] }> {
  const groups: Map<string, Props["events"]> = new Map();
  const tbd: Props["events"] = [];
  for (const event of events) {
    if (!event.data.date) {
      tbd.push(event);
      continue;
    }
    const year = String(new Date(sortKey(event)).getFullYear());
    if (!groups.has(year)) {
      groups.set(year, []);
    }
    groups.get(year)!.push(event);
  }
  const grouped = Array.from(groups.entries()).map(([year, events]) => ({
    year,
    events,
  }));
  return tbd.length ? [{ year: "TBD", events: tbd }, ...grouped] : grouped;
}

function EventList({ events }: { events: Props["events"] }) {
  const yearGroups = useMemo(() => groupByYear(events), [events]);

  return (
    <div className="event-list">
      {yearGroups.map(({ year, events }) => (
        <div key={year} className="event-year-group">
          <h4 className="year-header">{year}</h4>
          <ul>
            {events.map((event) => (
              <li key={event.id}>
                {event.data.date && (
                  <span className="event-meta">
                    <b>{event.data.location && `[${event.data.location}] `}</b>
                    {formatCompactDateRange(
                      new Date(event.data.date),
                      event.data.endDate ? new Date(event.data.endDate) : null,
                    )}
                    {event.data.institution && (
                      <> ({event.data.institution[0]})</>
                    )}
                  </span>
                )}
                <p>
                  {event.data.link ? (
                    <a href={event.data.link}>{event.data.title}</a>
                  ) : (
                    event.data.title
                  )}
                  {event.data.subtext && (
                    <span className="descriptionText">
                      {" "}
                      {event.data.subtext}
                    </span>
                  )}
                </p>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function hasEnoughInfo(event: Props["events"][number]): boolean {
  return Boolean(event.data.date || event.data.link || event.data.location);
}

export function EventsView({ events, upcomingOnly = false }: Props) {
  const visibleEvents = useMemo(() => events.filter(hasEnoughInfo), [events]);
  // Upcoming: soonest first. Events that have already started (e.g. an open
  // exhibition) are placed by their end date.
  const upcomingEvents = useMemo(
    () =>
      visibleEvents
        .filter((event) =>
          isEventForthcoming(
            event.data.date,
            event.data.endDate,
            event.data.forthcoming,
          ),
        )
        .sort((a, b) => sortKey(a) - sortKey(b)),
    [visibleEvents],
  );
  const pastEvents = useMemo(
    () =>
      visibleEvents
        .filter(
          (event) =>
            !isEventForthcoming(
              event.data.date,
              event.data.endDate,
              event.data.forthcoming,
            ),
        )
        .sort((a, b) => sortKey(b) - sortKey(a)),
    [visibleEvents],
  );

  return (
    <div className="eventsView">
      {upcomingEvents.length > 0 && (
        <section className="events-section upcoming">
          <h3>upcoming</h3>
          <EventList events={upcomingEvents} />
        </section>
      )}
      {!upcomingOnly && pastEvents.length > 0 && (
        <section className="events-section past">
          <h3>past</h3>
          <EventList events={pastEvents} />
        </section>
      )}
      <a href="/events" className="sidebarEventsMore">
        all events →
      </a>
    </div>
  );
}
