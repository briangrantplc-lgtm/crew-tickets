import { dayName, hoursLink, type HoursDay } from '../lib/hours'

/** Covers Prints when an earlier day on an hourly project still has no hours. There is no way past it but entering them. */
export default function HoursBlock({ day }: { day: HoursDay }) {
  return (
    <div className="modal blocking">
      <div className="sheetcard">
        <div className="mhead"><b>Hours needed for {dayName(day.date)}</b></div>
        <p>Project {day.number} is paid by the hour, and footage was entered that day without any hours. Enter them to go on.</p>
        <a className="button primary" href={hoursLink(day)}>Enter hours</a>
      </div>
    </div>
  )
}
