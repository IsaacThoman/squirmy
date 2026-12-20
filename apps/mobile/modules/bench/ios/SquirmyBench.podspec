Pod::Spec.new do |s|
  s.name           = 'SquirmyBench'
  s.version        = '1.0.0'
  s.summary        = 'Bench mode instruments for Squirmy'
  s.description    = 'Frame, thread CPU and memory monitors, the launch environment and result files for bench builds.'
  s.license        = 'GPL-3.0-or-later'
  s.author         = 'Squirmy'
  s.homepage       = 'https://github.com/IsaacThoman/squirmy'
  s.platforms      = { :ios => '26.0', :tvos => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.{swift,m,h}'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
