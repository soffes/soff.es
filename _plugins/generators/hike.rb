require "json"
require "net/http"

# Jekyll generator to fetch the hike `/hike` shows, once per build, from the
# Blazes server. It has everything the page needs, already worked out. `/pct`
# is the same page with sample data, from `_data/pct.json`.
#
# `BLAZES_PAGE_URL` is where a hiker's current hike is, such as
# `https://<server>/v1/users/<id>/page`. The server answers with nothing when
# they aren't on one, and the page says so, as it does without this set.
#
# `BLAZES_TILES_URL` is where the trails' maps are: `<trail>.pmtiles` and
# `<trail>-dark.pmtiles` for each. Without it the page only draws the trail's
# line. Locally it's what `rake tiles` serves.
class HikeGenerator < Jekyll::Generator
  PAGE = "hike.html".freeze
  LOCAL_TILES_URL = "http://localhost:4003".freeze

  safe true
  priority :high

  def generate(site)
    puts "        - Hike"

    add_tiles(site.data["pct"])
    site.data["hike"] = fetch
    return unless (hike = site.data["hike"])

    add_tiles(hike)
    page = site.pages.find { |page| page.relative_path == PAGE }
    page.data["title"] = hike["trail"]["name"] if page
  end

  private

  def production?
    ENV["JEKYLL_ENV"] == "production"
  end

  def add_tiles(hike)
    url = ENV["BLAZES_TILES_URL"].to_s.chomp("/")
    url = LOCAL_TILES_URL if url.empty? && !production?
    return if url.empty?

    trail = hike["trail"]["id"]
    hike["tiles_url"] = "#{url}/#{trail}.pmtiles"
    hike["dark_tiles_url"] = "#{url}/#{trail}-dark.pmtiles"
  end

  # The hike, or nil when there isn't one on.
  def fetch
    url = ENV["BLAZES_PAGE_URL"].to_s
    if url.empty?
      puts "          BLAZES_PAGE_URL isn't set, so there's no hike"
      return
    end

    uri = URI.parse(url)
    options = {use_ssl: uri.scheme == "https", open_timeout: 10, read_timeout: 30}
    response = Net::HTTP.start(uri.host, uri.port, **options) { |http| http.get(uri.request_uri) }
    return if response.is_a?(Net::HTTPNoContent)
    raise "the server answered #{response.code}" unless response.is_a?(Net::HTTPSuccess)

    JSON.parse(response.body)
  rescue => error
    # Failing the build keeps the last deploy up. Carrying on would say there's
    # no hike when there is.
    raise "Couldn't fetch the hike: #{error.message}" if production?

    puts "          Showing no hike: #{error.message}"
    nil
  end
end
