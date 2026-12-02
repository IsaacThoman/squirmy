Pod::Spec.new do |s|
  s.name           = 'SquirmyWebSocket'
  s.version        = '1.0.0'
  s.summary        = 'A WebSocket for Squirmy off the main thread'
  s.description    = 'WebSockets on URLSessionWebSocketTask whose messages reach JavaScript without waiting for the main thread.'
  s.license        = 'GPL-3.0-or-later'
  s.author         = 'Squirmy'
  s.homepage       = 'https://github.com/IsaacThoman/squirmy'
  s.platforms      = { :ios => '16.4', :tvos => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.swift'
end
