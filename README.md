# soff.es

This is my website.

## Running Locally

First get the dependencies:

``` shell
$ bundle
$ npm i
```

Optionally, import blog posts:

``` shell
$ bundle exec rake import
```

Now start the server:

``` shell
$ bundle exec rake server
```

Enjoy.

## Photo Row Editor

A local tool for laying out `<photo-row>` blocks. It uses the real `<photo-row>`
element and `base.css`, so what you see is what the post will look like. It is
excluded from the build and never deployed.

``` shell
$ bundle exec rake tools
```

Drop a post's folder on the page, arrange the photos, then copy the markup into
the post. Photos are read in the browser and never uploaded. The post is saved
in the browser, so a reload keeps it; **Start over** clears it.

The task rebuilds the TypeScript as it changes, so editing the tool is a matter
of saving and reloading.

It's served rather than opened from disk because Safari blocks reading a dropped
folder, and the clipboard, on `file:` pages.
