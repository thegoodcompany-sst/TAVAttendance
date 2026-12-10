require "nanaimo"
require "yaml"

packages = YAML.safe_load(File.read("project.yml")).fetch("packages")
project = Nanaimo::Reader.new(File.read("TAVAttendance.xcodeproj/project.pbxproj")).parse!.as_ruby
references = project.fetch("objects").values.select { |object| object["isa"] == "XCRemoteSwiftPackageReference" }

errors = packages.map do |name, package|
  minimum = package["from"]
  next unless minimum

  url = package.fetch("url")
  expected = { "kind" => "upToNextMajorVersion", "minimumVersion" => minimum }
  requirements = references.select { |reference| reference["repositoryURL"] == url }
                           .map { |reference| reference.fetch("requirement") }
  next if requirements == [expected]

  "#{name}: iOS/project.yml packages.#{name}.from is #{minimum}, but the generated project has " \
    "#{requirements.empty? ? 'no matching reference' : requirements.inspect}. " \
    "Set the intended minimum in iOS/project.yml, then run xcodegen generate from iOS."
end.compact

abort errors.join("\n") unless errors.empty?
