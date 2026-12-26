// Compile with MaiChat's actual Foundation-only frame type. The input is
// either the displayed PNG or one local fixture frame, never a login token.
import Foundation
import CoreImage

@main
struct StudioPhoneCheck {
  static func main() throws {
    let args = CommandLine.arguments
    let input = FileHandle.standardInput.readDataToEndOfFile()
    let output: Data
    switch args[1] {
    case "scan":
      guard let png = CIImage(data: input),
        let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: nil,
          options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]),
        let code = detector.features(in: png).first as? CIQRCodeFeature,
        let text = code.messageString, let url = URLComponents(string: text),
        url.scheme == "maichat", url.host == "auth", url.path == "/studio",
        url.queryItems?.count == 1, let item = url.queryItems?.first,
        item.name == "request_id", let id = item.value, UUID(uuidString: id) != nil
      else { throw CocoaError(.fileReadCorruptFile) }
      output = Data(id.utf8)
    case "list":
      output = try StudioSessionFrame.list(device: args[2]).encoded()
    case "input":
      output = try StudioSessionFrame.input(device: args[2], session: args[3],
        text: String(decoding: input, as: UTF8.self)).encoded()
    // Reuse the iOS envelope to obtain the session frame and attachment descriptor.
    case "file":
      let attachment = StudioAttachment(kind: args[4], name: args[5], size: Int(args[6])!)
      output = try StudioFileEnvelope.input(device: args[2], session: args[3],
        text: String(decoding: input, as: UTF8.self), attachment: attachment).encoded()
    case "decode-file":
      output = try StudioFileEnvelope.decode(input).encoded()
    case "decode":
      output = try StudioSessionFrame.decode(input).encoded()
    default:
      throw CocoaError(.fileReadUnknown)
    }
    FileHandle.standardOutput.write(output)
  }
}
