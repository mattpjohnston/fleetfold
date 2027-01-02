import { describe, expect, it } from "vitest";
import { parseCourseText } from "./courseParser";

describe("Custom course-mark import (JSON and CSV)", () => {
  it("parses custom club course JSON, computes centroid origin, and enforces NOT FOR NAVIGATION", () => {
    const course = parseCourseText(
      JSON.stringify({
        name: "Strangford Lough Evening Series",
        marks: [
          { id: "N", label: "North Buoy", lat: 54.48, lon: -5.62, roundingSide: "starboard" },
          { id: "S", label: "South Gate", lat: 54.47, lon: -5.625 },
        ],
        roundingSequence: ["N", "S", "N", "S"],
        chartAttribution: "Club GPS survey",
      }),
      "json",
    );

    expect(course.name).toBe("Strangford Lough Evening Series");
    expect(course.marks).toHaveLength(2);
    expect(course.marks[0]!.roundingSide).toBe("starboard");
    expect(course.marks[1]!.roundingSide).toBe("port");
    expect(course.roundingSequence).toEqual(["N", "S", "N", "S"]);
    expect(course.startLine).toHaveLength(2);
    expect(course.shorelinePolygons).toEqual([]);
    expect(course.chartAttribution).toContain("NOT FOR NAVIGATION");
  });

  it("parses quoted CSV marks including explicit start line points and rounding sequence", () => {
    const csv = [
      '"id","label","lat","lon","side","role","sequence"',
      '"PIN","Pin End","54.4690","-5.6260","","start_pin",""',
      '"COMM","Committee","54.4690","-5.6240","","start_comm",""',
      '"A","Mark Alpha, North","54.4790","-5.6220","port","mark","A|B|A"',
      '"B","Mark Bravo","54.4700","-5.6250","starboard","mark",""',
    ].join("\n");

    const course = parseCourseText(csv, "csv");
    expect(course.marks).toHaveLength(2);
    expect(course.marks[0]!.label).toBe("Mark Alpha, North");
    expect(course.marks[1]!.roundingSide).toBe("starboard");
    expect(course.startLine[0]).toEqual({ lat: 54.469, lon: -5.626 });
    expect(course.startLine[1]).toEqual({ lat: 54.469, lon: -5.624 });
    expect(course.roundingSequence).toEqual(["A", "B", "A"]);
    expect(course.chartAttribution).toContain("NOT FOR NAVIGATION");
  });

  it("rejects unknown roundingSequence marks, duplicate IDs, and invalid coordinates", () => {
    expect(() =>
      parseCourseText(
        JSON.stringify({
          marks: [{ id: "A", lat: 54.5, lon: -5.6 }],
          roundingSequence: ["A", "Z"],
        }),
      ),
    ).toThrow(/unknown mark "Z"/i);

    expect(() =>
      parseCourseText(
        JSON.stringify([
          { id: "A", lat: 54.5, lon: -5.6 },
          { id: "A", lat: 54.51, lon: -5.61 },
        ]),
      ),
    ).toThrow(/duplicate/i);

    expect(() => parseCourseText(JSON.stringify([{ id: "A", lat: 99, lon: -5.6 }]))).toThrow(
      /invalid mark/i,
    );
  });

  it("strictly rejects non-decimal coordinates, null/empty JSON lat, and honors CSV order and comma sequence", () => {
    // 1. Degrees and minutes CSV -> reject with row number
    expect(() => parseCourseText("id,lat,lon\nW,54 43.20,-5 48.30\n", "csv")).toThrow(/row 2/i);
    // 2. Hemisphere suffix CSV -> reject with row number
    expect(() => parseCourseText("id,lat,lon\nW,54.71,5.6W\n", "csv")).toThrow(/row 2/i);
    // 3. Out-of-range CSV latitude -> reject instead of silently dropping mark
    expect(() =>
      parseCourseText("id,lat,lon\nW,54.71,-5.80\nG,594.5,-5.79\nL,54.70,-5.80\n", "csv"),
    ).toThrow(/row 3/i);
    // 4. JSON null or empty string lat -> reject instead of coercing to 0
    expect(() =>
      parseCourseText(JSON.stringify([{ id: "W", lat: null, lon: -5.8 }]), "json"),
    ).toThrow(/index 0/i);
    expect(() =>
      parseCourseText(JSON.stringify([{ id: "W", lat: "", lon: -5.8 }]), "json"),
    ).toThrow(/index 0/i);

    // 5. CSV order column sorts marks for default roundingSequence
    const ordered = parseCourseText("id,lat,lon,order\nL,54.47,-5.62,2\nW,54.48,-5.62,1\n", "csv");
    expect(ordered.roundingSequence).toEqual(["W", "L"]);
    expect(() => parseCourseText("id,lat,lon,order\nW,54.48,-5.62,abc\n", "csv")).toThrow(/order/i);

    // 6. Quoted comma-separated sequence column is honored
    const commaSeq = parseCourseText(
      '"id","lat","lon","sequence"\n"W","54.48","-5.62","W,L,W,L"\n"L","54.47","-5.62",""\n',
      "csv",
    );
    expect(commaSeq.roundingSequence).toEqual(["W", "L", "W", "L"]);
  });
});
