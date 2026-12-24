require "cgi"
require "json"

# Liquid filters for `/hike`. The server works out the numbers; these only turn
# them into shapes and text.
module HikeFilters
  # The icons in `_includes/icons/hike`, each the closest there is to the SF
  # Symbol the app shows.
  WEATHER_ICONS = {
    "clear" => "sun", "hot" => "sun", "mostlyClear" => "sun-dim", "partlyCloudy" => "cloud-sun",
    "mostlyCloudy" => "cloud", "cloudy" => "cloud", "foggy" => "cloud-fog", "haze" => "haze", "smoky" => "haze",
    "drizzle" => "cloud-drizzle", "sunShowers" => "cloud-sun-rain", "rain" => "cloud-rain",
    "heavyRain" => "cloud-rain-wind", "thunderstorms" => "cloud-lightning",
    "isolatedThunderstorms" => "cloud-lightning", "scatteredThunderstorms" => "cloud-lightning",
    "strongStorms" => "cloud-lightning", "tropicalStorm" => "tornado", "hurricane" => "tornado",
    "snow" => "cloud-snow", "flurries" => "cloud-snow", "heavySnow" => "cloud-snow", "sunFlurries" => "sun-snow",
    "blowingSnow" => "snowflake", "blizzard" => "snowflake", "sleet" => "cloud-hail",
    "freezingRain" => "cloud-hail", "freezingDrizzle" => "cloud-hail", "hail" => "cloud-hail",
    "wintryMix" => "cloud-hail", "windy" => "wind", "breezy" => "wind", "blowingDust" => "wind",
    "frigid" => "thermometer-snowflake"
  }.freeze

  MOOD_ICONS = {5 => "star", 4 => "smile", 3 => "circle-minus", 2 => "tired", 1 => "wrecked"}.freeze

  # The drawings' own sizes: tall for a trail that goes north or south, and
  # wide for one that goes east or west.
  TALL = [600, 1000].freeze
  WIDE = [1500, 600].freeze

  # The path of an icon to include, or nothing for a condition added since.
  def weather_icon(condition)
    icon = WEATHER_ICONS[condition && condition["value"]]
    "icons/hike/#{icon}.svg" if icon
  end

  def mood_icon(mood)
    icon = MOOD_ICONS[mood && mood["value"]]
    "icons/hike/#{icon}.svg" if icon
  end

  def wide_trail?(hike)
    hike["trail"]["direction"].to_s.match?(/east|west/i)
  end
  alias_method :is_wide, :wide_trail?

  # "1,947.6", or "1,948" with no decimals.
  def grouped(number, decimals = 1)
    whole, fraction = format("%.#{decimals.to_i}f", number.to_f).split(".")
    [whole.gsub(/(\d)(?=(\d{3})+$)/, "\\1,"), fraction].compact.join(".")
  end

  # Text someone typed, made safe, with its links linked. Escaping comes
  # first: the other way around, a stray `<` could break the page.
  def comment_html(text)
    CGI.escapeHTML(text.to_s.strip)
      .gsub(%r{https?://[^\s<]+[^\s<.,;:!?)]}) { |url| %(<a href="#{url}">#{url}</a>) }
      .gsub(/\R/, "<br>")
  end

  # The pace chart's bars, a week of them, the same as the app's: the latest
  # on the right, a zero in grey, and short faint bars on the left for days
  # there haven't been yet. Before there are any, they're the shape of a week.
  def pace_bars(days)
    days = Array(days)
    longest = days.map { |day| day["miles"] }.max.to_f
    bars = days.map do |day|
      height = longest.positive? ? (day["miles"] / longest * 100).round : 0
      {"date" => day["date"], "miles" => day["miles"], "height" => height, "is_zero" => day["is_zero"]}
    end
    placeholders = days.empty? ? [60, 80, 50, 90, 70, 100, 75] : [20] * (7 - days.count)
    placeholders.map { |height| {"height" => height} } + bars
  end

  # The line of the elevation chart, in a 1000 by 100 drawing.
  def elevation_line(elevation)
    points = elevation["points"]
    length = points.last.first.to_f
    "M" + points.map { |mile, rise|
      "#{(mile / length * 1000).round(1)},#{(100 - rise * 100).round(1)}"
    }.join("L")
  end

  # Who the trail's data is from, linked to it, and its licence. A file from
  # before December 2026 has the whole line as the name.
  def trail_credit(credit)
    return unless credit

    name = link_to(credit["name"], credit["source"])
    name = "Trail data: #{name}" unless credit["name"].start_with?("Trail data")
    "<p>#{[name, link_to(credit["license"], credit["license_url"])].compact.join(", ")}</p>"
  end

  # The days that have check-ins, newest first, each with its own.
  def hike_log(hike)
    check_ins = hike["check_ins"].to_h { |check_in| [check_in["id"], check_in] }
    hike["days"].reverse.filter_map do |day|
      items = day["check_ins"].filter_map { |id| check_ins[id] }.reverse
      day.merge("items" => items) unless items.empty?
    end
  end

  # The whole trail, as paths for an SVG.
  def trail_map(hike)
    walked = hike["walked"]["coordinates"]
    ahead = hike["ahead"]["coordinates"]
    draw(hike, frame(walked + ahead, 0.04, drawing_size(hike)), 1)
  end

  # The last couple of days and what's next, as paths for an SVG, with a dot
  # for each check-in.
  def nearby_map(hike)
    return unless (box = hike["nearby"])

    draw(hike, frame([[box["west"], box["south"]], [box["east"], box["north"]]], 0.08, drawing_size(hike)), 2)
  end

  # What the live map draws. Only numbers, kinds and IDs, so it's safe inside
  # a script element.
  def map_json(hike)
    dots = hike["check_ins"].filter_map do |check_in|
      next unless (location = point(check_in["location"]))

      {id: check_in["id"], kind: check_in["kind"], point: rounded(location)}
    end

    JSON.generate(
      tiles: hike["tiles_url"],
      dark_tiles: hike["dark_tiles_url"],
      walked: hike["walked"]["coordinates"].map { |point| rounded(point) },
      ahead: hike["ahead"]["coordinates"].map { |point| rounded(point) },
      here: point(hike["position"])&.then { |point| rounded(point) },
      nearby: hike["nearby"]&.values_at("west", "south", "east", "north"),
      dots: dots.reverse
    )
  end

  private

  def link_to(text, url)
    return unless text
    return CGI.escapeHTML(text) unless url.to_s.start_with?("https://")

    %(<a href="#{CGI.escapeHTML(url)}">#{CGI.escapeHTML(text)}</a>)
  end

  def point(location)
    [location["longitude"], location["latitude"]] if location
  end

  # To about a metre.
  def rounded(point)
    point.map { |degrees| degrees.round(5) }
  end

  # Web Mercator, the way every other map is drawn, in degrees.
  def project((longitude, latitude))
    radians = latitude * Math::PI / 180
    [longitude, -Math.log(Math.tan(Math::PI / 4 + radians / 2)) * 180 / Math::PI]
  end

  def drawing_size(hike)
    wide_trail?(hike) ? WIDE : TALL
  end

  # The part of the world to show: everything in `points`, with a margin, in
  # the drawing's own shape so it fills it.
  def frame(points, margin, size)
    xs, ys = points.map { |point| project(point) }.transpose
    shape = size[0].to_f / size[1]
    height = [ys.max - ys.min, (xs.max - xs.min) / shape].max * (1 + margin * 2)
    width = height * shape
    {
      x: (xs.min + xs.max - width) / 2,
      y: (ys.min + ys.max - height) / 2,
      scale: size[1] / height,
      size: size
    }
  end

  def draw(hike, frame, decimals)
    place = lambda do |point|
      x, y = project(point)
      [((x - frame[:x]) * frame[:scale]).round(decimals), ((y - frame[:y]) * frame[:scale]).round(decimals)]
    end

    dots = hike["check_ins"].filter_map do |check_in|
      next unless (location = point(check_in["location"]))

      x, y = place.call(location)
      next unless visible?(x, y, frame[:size])

      {"x" => x, "y" => y, "kind" => check_in["kind"], "id" => check_in["id"]}
    end

    result = {
      "size" => frame[:size],
      "walked" => path(hike["walked"]["coordinates"].map(&place), frame[:size]),
      "ahead" => path(hike["ahead"]["coordinates"].map(&place), frame[:size]),
      "dots" => dots.reverse
    }
    if (here = point(hike["position"]))
      result["here"] = place.call(here)
    end
    result
  end

  def visible?(x, y, size, margin = 0)
    x.between?(-margin, size[0] + margin) && y.between?(-margin, size[1] + margin)
  end

  # An SVG path, without points that land on the one before or that are well
  # outside the map.
  def path(points, size)
    commands = []
    last = nil
    is_drawing = false
    points.each do |x, y|
      next if [x, y] == last

      last = [x, y]
      if visible?(x, y, size, 200)
        commands << "#{is_drawing ? "L" : "M"}#{x} #{y}"
        is_drawing = true
      else
        is_drawing = false
      end
    end
    commands.join
  end
end

Liquid::Template.register_filter(HikeFilters)
