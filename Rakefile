desc "Update blog repo and import published posts"
task :import do
  if File.directory?("tmp/blog")
    system "cd tmp/blog && git pull origin main && cd .."
  else
    system "mkdir -p tmp"
    system "git clone https://github.com/soffes/blog.git tmp/blog"
  end

  import_directory("tmp/blog/published", "blog/_posts")
  import_directory("tmp/blog/drafts", "blog/_drafts")
end

namespace :import do
  desc "Import local posts"
  task :local do
    abort "Expected blog directory at `../blog/`" unless File.directory?("../blog")
    import_directory("../blog/published")
  end

  desc "Import local drafts"
  task :drafts do
    abort "Expected blog directory at `../blog/`" unless File.directory?("../blog")
    import_directory("../blog/drafts")
  end
end

desc "Build"
task :build do
  Rake::Task["import"].invoke unless File.directory?("blog/_posts")

  sh "npm run build && bundle exec jekyll build --drafts --config _config.yml --trace"
end

task default: :build

desc "Clean generated code"
task :clean do
  system "rm -rf blog/_posts blog/_drafts _site assets/blog .jekyll-cache _assets/js"
end

desc "Local server"
task :server do
  sh "npm run build && bundle exec jekyll serve --drafts --trace --future --watch"
end

# Served rather than opened from disk because Safari blocks a lot on `file:`,
# including reading a dropped folder and writing to the clipboard.
desc "Photo row editor"
task :tools do
  require "webrick"
  require_relative "_plugins/markdown_processor"

  port = ENV.fetch("PORT", "8080").to_i

  # Built once up front so the page has scripts the moment it opens, then
  # rebuilt on every change. CSS and HTML are served straight from disk and
  # need no step; with `no-cache` below, a reload always picks up all three.
  sh "npm run build && npm run build:editor"

  tsc = File.join(__dir__, "node_modules/.bin/tsc")
  watchers = [
    spawn(tsc, "--watch", "--preserveWatchOutput"),
    spawn(tsc, "-p", "tsconfig.editor.json", "--watch", "--preserveWatchOutput")
  ]

  markdown = Redcarpet::Markdown.new(
    CustomMarkdownRenderer,
    Jekyll::Converters::Markdown::Custom::OPTIONS
  )

  server = WEBrick::HTTPServer.new(
    Port: port,
    BindAddress: "127.0.0.1",
    DocumentRoot: __dir__,
    AccessLog: [],
    Logger: WEBrick::Log.new(File::NULL),
    # WEBrick sends no Cache-Control, so browsers (Safari especially) guess a
    # freshness lifetime and keep running a stale editor.js after a rebuild.
    # `no-cache` still allows the cached copy, but only after a cheap ETag
    # check confirms it's current.
    RequestCallback: ->(_request, response) { response["Cache-Control"] = "no-cache" }
  )

  # So the preview renders prose through the site's own markdown pipeline
  # instead of approximating it in JavaScript.
  server.mount_proc("/render") do |request, response|
    response["Content-Type"] = "text/html; charset=utf-8"
    response.body = markdown.render(request.body.to_s)
  end

  trap("INT") { server.shutdown }

  Thread.new do
    sleep 1
    system "open", "http://localhost:#{port}/tools/editor/"
  end

  puts "Editor on http://localhost:#{port}/tools/editor/ -- ^C to stop."
  begin
    server.start
  ensure
    watchers.each do |pid|
      Process.kill("TERM", pid)
      Process.wait(pid)
    rescue Errno::ESRCH, Errno::ECHILD
      # Already gone; ^C reaches the watchers too.
    end
  end
end

# The trails' maps are too big to keep here. On the site they come from a bucket,
# and this stands in for that: the browser reads pieces of one big file, from
# another address.
desc "Serve the trails' maps for /hike and /pct"
task :tiles do
  require "webrick"

  directory = ENV.fetch("TILES", File.join(__dir__, "../mono/Apps/Blazes/data/build"))
  abort "There's no pct.pmtiles in #{directory}" unless File.file?(File.join(directory, "pct.pmtiles"))

  server = WEBrick::HTTPServer.new(
    Port: 4003,
    BindAddress: "127.0.0.1",
    DocumentRoot: directory,
    AccessLog: [],
    Logger: WEBrick::Log.new(File::NULL),
    RequestCallback: lambda do |_request, response|
      response["Access-Control-Allow-Origin"] = "*"
      response["Access-Control-Expose-Headers"] = "ETag"
    end
  )
  trap("INT") { server.shutdown }
  trap("TERM") { server.shutdown }
  puts "Maps on http://localhost:4003 -- ^C to stop."
  server.start
end

namespace :lint do
  desc "Lint Ruby"
  task :ruby do
    sh "bundle exec standardrb"
  end

  desc "Lint YAML"
  task :yaml do
    if `which yamllint`.chomp.empty?
      abort "yamllint is not installed. Install it with `pip3 install yamllint`."
    end

    sh "yamllint -c .yamllint.yml ."
  end
end

desc "Run all linters"
task lint: %i[lint:ruby lint:yaml]

private

def import_directory(source, destination = "blog/_posts")
  unless File.directory?(source)
    puts "Missing directory `#{source}`"
    return
  end

  splat = "#{source}/*"
  return if Dir[splat].empty?

  system %(rm -rf #{destination})
  system %(mkdir -p #{destination})
  system %(mkdir -p assets/blog)
  system %(cp -r #{splat} #{destination})

  limit = ENV["LIMIT"]
  Dir["#{destination}/*"].reverse.each_with_index do |dir, i|
    if limit && i >= limit.to_i
      system %(rm -rf "#{dir}")
      next
    end

    # Move post
    md = Dir["#{dir}/*.{md,markdown}"].first
    system %(mv "#{md}" "#{dir}.md")

    # Remove existing assets
    assets_destination = File.join("assets/blog", File.basename(dir))
    system %(rm -rf #{assets_destination})

    # Copy assets
    if Dir.empty?(dir)
      system %(rm -rf #{dir})
    else
      system %(mv #{dir} #{assets_destination})
    end
  end
end
